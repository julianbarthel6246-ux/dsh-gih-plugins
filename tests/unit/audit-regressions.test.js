import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { BM25Index } from '../../src/bm25.js';
import {
  createStandaloneHost,
  CapabilityRegistry,
  ExperienceStore,
  SubagentOrchestrator,
  LightGuard,
  RuntimeObserver,
  EventLedger,
  TopologyEngine,
  StorageAdapter,
  McpBridge,
  MultiModelRouter,
  renderInspectorHtml,
} from '../../src/index.js';

test('Regression: BM25Index handles empty corpus, empty docs, and deduplicates repeated query terms', () => {
  const idx = new BM25Index();
  idx.build();
  assert.deepEqual(idx.search('anything'), []);

  idx.addDocument('empty', [{ text: '', weight: 1 }], { id: 'empty' });
  idx.addDocument('doc1', [{ text: 'duckdb analytics', weight: 1 }], { id: 'doc1' });
  idx.build();

  const s1 = idx.search('duckdb')[0].score;
  const s2 = idx.search('duckdb duckdb duckdb')[0].score;
  assert.ok(s1 > 0);
  assert.equal(s1, s2);
});

test('Regression: CapabilityRegistry merges partial state without wiping defaults and clears hash on unregister', () => {
  const reg = new CapabilityRegistry();
  reg.register({
    id: 'partial-cap',
    name: 'Partial',
    domain: '基础操作',
    purpose: 'test',
    state: { installed: true },
  });
  const cap = reg.get('partial-cap');
  assert.equal(cap.state.registered, true);
  assert.equal(cap.state.installed, true);
  assert.equal(reg.hashes.has('partial-cap'), true);

  reg.unregister('partial-cap');
  assert.equal(reg.hashes.has('partial-cap'), false);
});

test('Regression: ExperienceStore throws on corrupt JSON instead of swallowing and deeply freezes trace', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gih-exp-corrupt-'));
  const file = join(dir, 'corrupt.json');
  try {
    writeFileSync(file, '{ not valid json', 'utf8');
    assert.throws(() => new ExperienceStore({ storagePath: file }), SyntaxError);

    const store = new ExperienceStore();
    const tr = store.recordTrace({ capabilityId: 'cap_a', action: 'run', observedResult: 'ok' });
    assert.equal(Object.isFrozen(tr.capability), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Regression: createStandaloneHost emits tools/result with ok:false and durationMs on throw', async () => {
  const ctx = createStandaloneHost();
  const events = [];
  ctx.on('tools/result', (ev) => events.push(ev));
  ctx.tools.register({
    name: 'boom',
    execute: async () => {
      throw new Error('kaboom');
    },
  });

  await assert.rejects(() => ctx.tools.execute('boom', { x: 1 }), /kaboom/);
  assert.equal(events.length, 1);
  assert.equal(events[0].ok, false);
  assert.equal(typeof events[0].durationMs, 'number');
});

test('Regression: SubagentOrchestrator CAS handles missing keys with expectedVersion and deep-clones crossVerify', async () => {
  const orch = new SubagentOrchestrator({ guard: new LightGuard() });

  // expectedVersion > 0 on absent key must conflict
  const conflict = orch.blackboardWrite({ key: 'k1', value: 'v1', expectedVersion: 2 });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflict, true);

  // expectedVersion === 0 acts as create-if-absent
  const created = orch.blackboardWrite({ key: 'k1', value: 'v1', expectedVersion: 0 });
  assert.equal(created.ok, true);
  assert.equal(created.entry.version, 1);

  // crossVerify clones candidateOutput so caller cannot mutate verifier input
  const candidate = { nested: { ok: true } };
  const res = await orch.crossVerify({
    originalTask: 'check',
    candidateOutput: candidate,
    verifier: async (payload) => {
      payload.candidateOutput.nested.ok = false;
      return { seen: payload.candidateOutput.nested.ok };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(candidate.nested.ok, true);
});

test('Regression: RuntimeObserver maintains strictly monotonic seq after ring-buffer eviction', () => {
  const obs = new RuntimeObserver({ maxEvents: 2 });
  obs.recordEvent('e1');
  obs.recordEvent('e2');
  obs.recordEvent('e3');
  const seqs = obs.getSnapshot().recentEvents.map((e) => e.seq);
  assert.deepEqual(seqs, [2, 3]);
});

test('Regression: EventLedger query(limit:0) returns [] and verifyChain catches seq tampering', () => {
  const ledger = new EventLedger();
  ledger.append({ type: 'a', payload: { n: 1 } });
  ledger.append({ type: 'b', payload: { n: 2 } });
  assert.deepEqual(ledger.query({ limit: 0 }), []);
  assert.equal(ledger.verifyChain().valid, true);

  // Tamper seq on the second event and verify chain rejects it
  ledger._events[1] = { ...ledger._events[1], seq: 99 };
  const check = ledger.verifyChain();
  assert.equal(check.valid, false);
  assert.equal(check.brokenAtSeq, 99);
});

test('Regression: TopologyEngine rejects duplicate edges and escapes Mermaid special characters', () => {
  const topo = new TopologyEngine();
  topo.addNode({ id: 'n1', role: 'a[0] "quoted"' });
  topo.addNode({ id: 'n2', role: 'b(1)' });
  topo.addEdge({ from: 'n1', to: 'n2', relation: 'calls' });
  assert.throws(() => topo.addEdge({ from: 'n1', to: 'n2', relation: 'calls' }), /already exists/);

  const mermaid = topo.toMermaid();
  assert.match(mermaid, /flowchart TD/);
  assert.ok(!mermaid.includes('"quoted"'));
});

test('Regression: StorageAdapter readLog(limit:0) returns []', async () => {
  const store = new StorageAdapter();
  await store.appendLog('ns', { a: 1 });
  assert.deepEqual(await store.readLog('ns', { limit: 0 }), []);
});

test('Regression: McpBridge SHA-256 fingerprint is invariant to nested inputSchema key order', () => {
  const bridge = new McpBridge();
  const fp1 = bridge.fingerprintToolList('srv', [
    { name: 't', description: 'd', inputSchema: { b: 2, a: { y: 1, x: 2 } } },
  ]);
  const fp2 = bridge.fingerprintToolList('srv', [
    { name: 't', description: 'd', inputSchema: { a: { x: 2, y: 1 }, b: 2 } },
  ]);
  assert.equal(fp1.hash, fp2.hash);
  assert.equal(fp2.drifted, false);
});

test('Regression: MultiModelRouter supports fast/slow latency tiers and preserves caller exclusions', () => {
  const router = new MultiModelRouter({
    models: [
      { id: 'm1', family: 'DeepSeek', provider: 'deepseek', strengths: ['reasoning', 'verification'], latency_tier: 'fast', context_window: 128000 },
      { id: 'm2', family: 'Anthropic', provider: 'anthropic', strengths: ['reasoning', 'verification'], latency_tier: 'medium', context_window: 200000 },
      { id: 'm3', family: 'Google', provider: 'google', strengths: ['reasoning', 'verification'], latency_tier: 'fast', context_window: 1000000 },
    ],
  });

  const fastOnly = router.filterCandidates({ profile: 'reasoning', maxLatencyTier: 'fast' });
  assert.deepEqual(fastOnly.map((m) => m.id).sort(), ['m1', 'm3']);

  const pair = router.selectCrossVerificationPair('m1', { excludeFamilies: ['Anthropic'] });
  assert.equal(pair.verifier.id, 'm3');
});

test('Regression: renderInspectorHtml escapes HTML and script tags in topology.activeTools', () => {
  const payload = "</script><script>alert('xss')</script>";
  const html = renderInspectorHtml({
    totalCapabilities: 1,
    domainCount: 1,
    topology: { activeTools: [payload] },
  });
  assert.ok(!html.includes(payload));
  assert.ok(html.includes('\\u003c/script\\u003e\\u003cscript\\u003e'));
});

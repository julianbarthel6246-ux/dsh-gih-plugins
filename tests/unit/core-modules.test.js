import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { BM25Index } from '../../src/bm25.js';
import {
  CapabilityRegistry,
  CapabilityAwareness,
  CapabilityLearning,
  OrgKnowledgeSpace,
  ExperienceStore,
  ContextMemoryBridge,
  RuntimeObserver,
} from '../../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

test('BM25Index supports bilingual Chinese + English weighted ranking', () => {
  const idx = new BM25Index();
  idx.addDocument('doc1', [{ text: 'Playwright 浏览器自动化测试', weight: 2 }], { id: 'doc1' });
  idx.addDocument('doc2', [{ text: 'PostgreSQL 关系数据库查询', weight: 2 }], { id: 'doc2' });
  idx.build();

  const resZh = idx.search('浏览器自动化');
  assert.equal(resZh[0].id, 'doc1');

  const resEn = idx.search('postgresql database');
  assert.equal(resEn[0].id, 'doc2');
});

test('CapabilityRegistry loads the capability catalog across 16 domains', () => {
  const reg = new CapabilityRegistry();
  reg.loadCatalogFile(join(ROOT, 'catalogs/open-capabilities.json'));

  const all = reg.list();
  assert.ok(all.length >= 100, `Expected >= 100 capabilities, got ${all.length}`);

  const domains = reg.getDomainsSummary();
  assert.equal(domains.length, 16, `Expected 16 domains, got ${domains.length}`);

  const firstDomain = domains[0].domain;
  const byDomain = reg.list({ domain: firstDomain });
  assert.ok(byDomain.length >= 3);
});

test('CapabilityAwareness provides L0 overview, L1/L2 discovery, and L3 inspect', () => {
  const reg = new CapabilityRegistry();
  reg.loadCatalogFile(join(ROOT, 'catalogs/open-capabilities.json'));
  const awareness = new CapabilityAwareness(reg, { enableProactiveHints: true });

  const l0 = awareness.getL0Overview();
  assert.equal(l0.level, 'L0');
  assert.equal(l0.stats.domainCount, 16);

  const disc = awareness.discover({ query: 'arxiv pubmed research', limit: 5 });
  assert.ok(disc.capabilities.length > 0);
  const firstId = disc.capabilities[0].id;

  const l2 = awareness.inspect(firstId, { depth: 'summary' });
  assert.equal(l2.found, true);
  assert.equal(l2.level, 'L2');

  const l3 = awareness.inspect(firstId, { depth: 'full' });
  assert.equal(l3.found, true);
  assert.equal(l3.level, 'L3');
  assert.ok('limitations' in l3.semantics);
  assert.ok('source' in l3.authoritative_contract);

  // v3.1: default suggestForContext does NOT inject unsolicited hints on ordinary prompts
  assert.equal(awareness.suggestForContext('需要抓取网页并做浏览器自动化'), null);
  reg.register({
    id: 'local_browser_tool',
    name: 'Local Browser Tool',
    domain: 'Web自动化与抓取',
    kind: 'tool',
    purpose: '网页抓取与浏览器自动化测试',
    state: { registered: true, installed: true, enabled: true, visible: true, authorized: true },
  });
  const optInAwareness = new CapabilityAwareness(reg, { enableProactiveHints: true });
  // v3.1: prompt text alone never triggers keyword-based routing even when proactive hints are enabled
  assert.equal(optInAwareness.suggestForContext('需要抓取网页并做浏览器自动化'), null);
  // Real runtime diagnostic context emits neutral advisory candidates
  const hint = optInAwareness.suggestForContext('', { diagnostic: { capabilityId: 'local_browser_tool' } });
  assert.ok(hint && hint.advisoryOnly === true && hint.candidates.length > 0);
  optInAwareness.dispose();
});

test('CapabilityLearning dryRun never fabricates success for uninstalled or failing tools', async () => {
  const reg = new CapabilityRegistry();
  reg.loadCatalogFile(join(ROOT, 'catalogs/open-capabilities.json'));
  const awareness = new CapabilityAwareness(reg);
  const exp = new ExperienceStore();
  const learning = new CapabilityLearning({ registry: reg, awareness, experience: exp });

  // Uninstalled catalog entry
  const uninstalled = reg.list().find((c) => !c.state.installed);
  assert.ok(uninstalled);
  const dryMissing = await learning.dryRun({ capabilityId: uninstalled.id, executor: async () => 'ok' });
  assert.equal(dryMissing.ok, false);
  assert.equal(dryMissing.stage, 'availability');

  // Installed capability that throws -> returns grounded contract diagnostic
  reg.register({
    id: 'test-flaky-tool',
    name: 'Test Flaky Tool',
    domain: '软件工程',
    kind: 'tool',
    purpose: '测试错误诊断',
    limitations: '仅支持 UTF-8 输入',
    alternatives: ['alt-tool'],
    state: { registered: true, installed: true, enabled: true, visible: true, authorized: true },
  });
  const dryErr = await learning.dryRun({
    capabilityId: 'test-flaky-tool',
    executor: async () => {
      throw new Error('Invalid encoding');
    },
  });
  assert.equal(dryErr.ok, false);
  assert.equal(dryErr.diagnostic.known_limitations, '仅支持 UTF-8 输入');
  assert.deepEqual(dryErr.diagnostic.alternatives, ['alt-tool']);

  // Missing executor -> refuses to fabricate
  const noExec = await learning.dryRun({ capabilityId: 'test-flaky-tool' });
  assert.equal(noExec.ok, false);
  assert.equal(noExec.stage, 'executor_missing');
});

test('OrgKnowledgeSpace loads entries across 9 disciplines with mandatory counter-applicability', () => {
  const ks = new OrgKnowledgeSpace();
  ks.loadDirectory(join(ROOT, 'knowledge'));

  assert.ok(ks.entries.size >= 50, `Expected >= 50 entries, got ${ks.entries.size}`);
  const validation = ks.validate();
  assert.equal(validation.ok, true, `Validation errors: ${JSON.stringify(validation.errors)}`);
  assert.equal(validation.coveredDisciplines.length, 9);

  const q = ks.query({ query: '过度组织 协调成本', type: 'case-study', limit: 5 });
  assert.ok(q.entries.length > 0);
});

test('ExperienceStore separates immutable Layer-1 traces from mutable Layer-2 hypotheses and persists to disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gih-exp-'));
  const file = join(dir, 'experience.json');
  try {
    const store = new ExperienceStore({ storagePath: file });
    const trace = store.recordTrace({
      capabilityId: 'mcp-server-duckdb',
      action: 'SELECT 1',
      observedResult: '1',
      ok: true,
    });
    assert.equal(Object.isFrozen(trace), true);

    const hyp = store.recordExperience({
      taskContext: '本地分析型查询',
      capabilityId: 'mcp-server-duckdb',
      actionDescription: '用 DuckDB 替代 Pandas 加载 2GB CSV',
      observedResultDescription: '耗时 1.2s',
      interpretationDescription: '大文件聚合优先考虑列式引擎',
      traceIds: [trace.trace_id],
    });
    assert.equal(hyp.interpretation.status, 'unverified_hypothesis');

    // Refuted hypotheses are excluded by default
    store.updateStatus(hyp.experience_id, 'refuted', '小文件场景开销反而更高');
    assert.equal(store.query({ query: 'DuckDB' }).totalMatched, 0);
    assert.equal(store.query({ query: 'DuckDB', includeRefuted: true }).totalMatched, 1);

    // Reload from disk
    const reloaded = new ExperienceStore({ storagePath: file });
    assert.equal(reloaded.traces.length, 1);
    assert.equal(reloaded.hypotheses.size, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ContextMemoryBridge protects pinned working memory and supports branch switching', async () => {
  const ctxBridge = new ContextMemoryBridge({ maxContextTokens: 1000 });
  ctxBridge.updateUsage([{ role: 'user', content: 'a'.repeat(300) }]);
  const status = ctxBridge.getContextStatus();
  assert.equal(status.pressure, 'low');

  ctxBridge.setWorkingMemory('user_constraint', '禁止修改 DSH 核心源码', { pinned: true });
  ctxBridge.setWorkingMemory('draft_plan', 'v1');

  // Cannot autonomously delete pinned constraint
  const delPinned = ctxBridge.deleteWorkingMemory('user_constraint');
  assert.equal(delPinned.ok, false);

  // Branching isolates scratchpad changes
  ctxBridge.createBranch('exp-branch');
  ctxBridge.setWorkingMemory('draft_plan', 'v2-experimental');
  assert.equal(ctxBridge.getWorkingMemory('draft_plan').value, 'v2-experimental');

  ctxBridge.switchBranch('main');
  assert.equal(ctxBridge.getWorkingMemory('draft_plan').value, 'v1');

  const compactRes = await ctxBridge.requestCompaction({ reason: 'manual_test' });
  assert.equal(compactRes.ok, true);
  assert.equal(compactRes.compacted, false);
});

test('RuntimeObserver tracks tool latencies, errors, and recent events', () => {
  const obs = new RuntimeObserver();
  obs.recordToolCall({ name: 'cap_discover', ok: true, durationMs: 12 });
  obs.recordToolCall({ name: 'cap_discover', ok: false, durationMs: 28 });
  obs.recordEvent('org/activate_tools', { count: 2 });

  const snap = obs.getSnapshot();
  assert.equal(snap.tools.cap_discover.calls, 2);
  assert.equal(snap.tools.cap_discover.errors, 1);
  assert.equal(snap.tools.cap_discover.avgMs, 20);
  assert.equal(snap.eventCount, 3);
});

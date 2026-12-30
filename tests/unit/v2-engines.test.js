import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import {
  EventLedger,
  TopologyEngine,
  DependencyResolver,
  StorageAdapter,
  CapabilityRegistry,
} from '../../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

test('EventLedger maintains tamper-evident hash chain, replays state, and persists JSONL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gih-ledger-'));
  const file = join(dir, 'events.jsonl');
  try {
    const ledger = new EventLedger({ storagePath: file });
    const e1 = ledger.append({ type: 'node/add', actor: 'main', payload: { id: 'a' }, correlationId: 'run-1' });
    const e2 = ledger.append({ type: 'node/add', actor: 'main', payload: { id: 'b' }, correlationId: 'run-1' });
    assert.equal(Object.isFrozen(e1), true);
    assert.equal(e2.prevHash, e1.hash);
    assert.equal(ledger.verifyChain().valid, true);

    const timeline = ledger.getTimeline('run-1');
    assert.equal(timeline.length, 2);

    const replayed = ledger.replay((acc, ev) => [...acc, ev.payload.id], []);
    assert.deepEqual(replayed, ['a', 'b']);

    // Reload from disk JSONL
    const reloaded = new EventLedger({ storagePath: file });
    assert.equal(reloaded.stats().totalEvents, 2);
    assert.equal(reloaded.verifyChain().valid, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TopologyEngine detects cycles, computes topological sort & critical path, and exports Mermaid/DOT', () => {
  const topo = new TopologyEngine();
  topo.addNode({ id: 'root', kind: 'coordinator', role: 'main' });
  topo.addNode({ id: 'workerA', kind: 'subagent', role: 'researcher' });
  topo.addNode({ id: 'workerB', kind: 'subagent', role: 'analyst' });
  topo.addNode({ id: 'verifier', kind: 'subagent', role: 'cold-start-verifier' });

  topo.addEdge({ from: 'root', to: 'workerA', relation: 'delegates', weight: 2 });
  topo.addEdge({ from: 'root', to: 'workerB', relation: 'delegates', weight: 5 });
  topo.addEdge({ from: 'workerA', to: 'verifier', relation: 'feeds', weight: 2 });
  topo.addEdge({ from: 'workerB', to: 'verifier', relation: 'feeds', weight: 3 });

  assert.equal(topo.detectCycles().hasCycles, false);
  const sorted = topo.topologicalSort();
  assert.equal(sorted[0], 'root');
  assert.equal(sorted[sorted.length - 1], 'verifier');

  const cp = topo.getCriticalPath();
  assert.equal(cp.ok, true);
  assert.equal(cp.totalWeight, 8);
  assert.deepEqual(cp.path, ['root', 'workerB', 'verifier']);

  const metrics = topo.getMetrics();
  assert.equal(metrics.nodeCount, 4);
  assert.equal(metrics.edgeCount, 4);

  assert.match(topo.toMermaid(), /flowchart TD/);
  assert.match(topo.toDot(), /digraph/);

  // Snapshot, introduce cycle, verify cycle detection, then restore
  const snap = topo.snapshot();
  topo.addEdge({ from: 'verifier', to: 'root', relation: 'loop' });
  assert.equal(topo.detectCycles().hasCycles, true);
  topo.restore(snap);
  assert.equal(topo.detectCycles().hasCycles, false);
});

test('DependencyResolver resolves capability dependencies, checks readiness, and suggests alternatives', () => {
  const reg = new CapabilityRegistry();
  reg.loadCatalogFile(join(ROOT, 'catalogs', 'open-capabilities.json'));
  const resolver = new DependencyResolver({ registry: reg });

  const sampleCap = reg.list().find((c) => Array.isArray(c.alternatives) && c.alternatives.length > 0);
  assert.ok(sampleCap);

  const deps = resolver.resolveDependencies(sampleCap.id);
  assert.equal(deps.found, true);

  const readiness = resolver.checkReadiness(sampleCap.id, { env: {}, availableBinaries: new Set() });
  assert.equal(typeof readiness.ready, 'boolean');

  const alts = resolver.suggestAlternatives(sampleCap.id);
  assert.ok(Array.isArray(alts));

  const plan = resolver.planActivation([sampleCap.id], { env: {} });
  assert.ok(Array.isArray(plan.steps));
  assert.ok(Array.isArray(plan.order));
});

test('StorageAdapter supports local filesystem key-value storage and JSONL log appending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gih-store-'));
  try {
    const store = new StorageAdapter({ baseDir: dir });
    await store.set('topology', 'snap1', { nodes: 3 });
    const loaded = await store.get('topology', 'snap1');
    assert.deepEqual(loaded, { nodes: 3 });

    const keys = await store.list('topology');
    assert.deepEqual(keys, ['snap1']);

    await store.appendLog('audit', { action: 'activate', tool: 'cap_discover' });
    await store.appendLog('audit', { action: 'deactivate', tool: 'cap_discover' });
    const logs = await store.readLog('audit', { limit: 1 });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].action, 'deactivate');

    await store.delete('topology', 'snap1');
    assert.equal(await store.get('topology', 'snap1'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildToolNameMap,
  parsePeerMetadata,
  PEER_EXTENSION_VERSION,
  isNativeSubagentTool,
  classifyNativeFsMutationTool,
  allocateDshChildName,
  isValidDshChildName,
  normalizeTargetKey,
  targetKeysOverlap,
  extractRawFileTargets,
  RuntimeSignalTracker,
  MAX_RUNTIME_HINT_BYTES,
  MAX_PROACTIVE_HINTS_PER_TASK,
  SAME_KIND_COOLDOWN_STEPS,
  ProjectMemoryStore,
  validateFactRecord,
  validateMetaRecord,
  RuntimeStatusTracker,
  MAX_TRACE_ENTRIES,
  formatHumanStatus,
} from '../../src/index.js';
import { GihWorkModeController, GihWorkModeCard } from '../../src/client.js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

test('W1 ToolNameMap: auto rename on P1 conflict, double-conflict withdrawal, prefixed mode, and template rewrite', () => {
  const autoMap = buildToolNameMap({
    logicalNames: ['cap_discover', 'org_manage'],
    occupiedNames: new Set(['cap_discover']),
    toolNaming: 'auto',
  });
  assert.equal(autoMap.publicName('cap_discover'), 'gih_cap_discover');
  assert.equal(autoMap.publicName('org_manage'), 'org_manage');
  assert.equal(autoMap.logicalName('gih_cap_discover'), 'cap_discover');
  const rewritten = autoMap.rewriteGihTemplate('Use cap_discover or org_manage.');
  assert.equal(rewritten, 'Use gih_cap_discover or org_manage.');
  assert.doesNotMatch(rewritten, /\bcap_discover\b/);

  const doubleMap = buildToolNameMap({
    logicalNames: ['cap_discover', 'org_manage'],
    occupiedNames: new Set(['cap_discover', 'gih_cap_discover']),
    toolNaming: 'auto',
  });
  assert.equal(doubleMap.publicName('cap_discover'), null);
  assert.equal(doubleMap.publicName('org_manage'), 'org_manage');
  assert.deepEqual(doubleMap.withdrawn, ['cap_discover']);
  assert.doesNotMatch(doubleMap.rewriteGihTemplate('Use cap_discover or org_manage.'), /\bcap_discover\b/);

  const prefixed = buildToolNameMap({
    logicalNames: ['cap_discover', 'org_manage'],
    occupiedNames: new Set(),
    toolNaming: 'prefixed',
  });
  assert.equal(prefixed.publicName('cap_discover'), 'gih_cap_discover');
  assert.equal(prefixed.publicName('org_manage'), 'gih_org_manage');
});

test('W1 peer metadata gih.peer.v1 validation enforces grantsPermissions=false and claimed status', () => {
  const ok = parsePeerMetadata({
    extension: PEER_EXTENSION_VERSION,
    provider: 'fixture-visual-check',
    tool: 'fixture_measure_points',
    offers: ['geometry.point-distance'],
    requires: ['rendered-frame', 'element-pair'],
    effectsClaimed: ['read-local'],
    egressClaimed: 'none',
    costClaimed: 'unknown',
    resultContract: { artifact: 'digest', criterion: 'id', outcome: ['pass', 'fail', 'unknown'], measurement: 'distance-css-px' },
    ownership: 'verifier',
    grantsPermissions: true, // must be forced to false
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.metadata.grantsPermissions, false);
  assert.equal(ok.metadata.claimStatus, 'claimed_unverified');
  assert.equal(ok.metadata.ownership, 'verifier');

  const bad = parsePeerMetadata({ extension: 'other.v1', provider: 'x', tool: 'y' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'UNSUPPORTED_PEER_EXTENSION');

  assert.equal(isNativeSubagentTool({ guidance: { order: 'TOOL_SUBAGENT' } }, 'delegate_probe'), true);
  assert.equal(classifyNativeFsMutationTool({ guidance: { order: 'TOOL_WRITE' } }, 'write'), 'write');
  assert.equal(classifyNativeFsMutationTool({ parameters: { file_path: {}, old_string: {}, new_string: {} } }, 'edit'), 'edit');
  assert.equal(classifyNativeFsMutationTool({ parameters: { input: {} } }, 'apply_patch'), 'apply_patch');
  assert.equal(classifyNativeFsMutationTool({ parameters: {} }, 'read'), null);
});

test('W2 DSH child name validation & allocation', () => {
  assert.equal(isValidDshChildName('lead'), false);
  assert.equal(isValidDshChildName('worker-1'), true);
  assert.equal(isValidDshChildName('1bad'), false);
  assert.equal(isValidDshChildName('UpperBad'), false);
  assert.equal(isValidDshChildName('a'.repeat(33)), false);

  const taken = new Set(['lead']);
  const n1 = allocateDshChildName('Task Alpha', taken);
  const n2 = allocateDshChildName('Task Alpha', taken);
  assert.ok(isValidDshChildName(n1));
  assert.ok(isValidDshChildName(n2));
  assert.notEqual(n1, n2);
});

test('W3 file-targets normalization (Windows/UNC/relative) and apply_patch extraction', async () => {
  const a = normalizeTargetKey('C:\\Work\\src\\a.txt', { cwd: 'C:\\Work' });
  const aDot = normalizeTargetKey('src/./A.TXT', { cwd: 'C:\\Work' });
  const ab = normalizeTargetKey('src/ab.txt', { cwd: 'C:\\Work' });
  const dir = normalizeTargetKey('src', { cwd: 'C:\\Work' });
  assert.equal(targetKeysOverlap(a, aDot), true);
  assert.equal(targetKeysOverlap(a, dir), true);
  assert.equal(targetKeysOverlap(a, ab), false);

  const unc1 = normalizeTargetKey('\\\\srv\\share\\dir\\f.txt');
  const unc2 = normalizeTargetKey('//SRV/SHARE/dir/./f.txt');
  assert.equal(targetKeysOverlap(unc1, unc2), true);

  const patch = '*** Begin Patch\n*** Add File: src/new.txt\n+hi\n*** Update File: src/b.txt\n*** Move to: src/a.txt\n@@ -1 +1 @@\n-x\n+y\n*** End Patch';
  const parsed = await extractRawFileTargets('apply_patch', { input: patch });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.targets.map((t) => [t.op, t.path]), [
    ['add', 'src/new.txt'],
    ['update', 'src/b.txt'],
    ['move_to', 'src/a.txt'],
  ]);

  const badPatch = await extractRawFileTargets('apply_patch', { input: '*** Bad Directive\n*** End Patch' });
  assert.equal(badPatch.ok, false);
  assert.equal(badPatch.code, 'GIH_UNRESOLVABLE_TARGET');
});

test('W4 RuntimeSignalTracker: 320B cap, max 2/task, 6-step cooldown, pure idempotency', () => {
  const sig = new RuntimeSignalTracker({ enabled: true });
  sig.advanceStep('a1', 1);
  assert.equal(sig.render('a1'), '');

  // Trigger 1: 3x identical failure
  assert.equal(sig.recordToolResult('a1', { toolName: 'edit', isError: true, errorCode: 'E1' }), false);
  assert.equal(sig.recordToolResult('a1', { toolName: 'edit', isError: true, errorCode: 'E1' }), false);
  assert.equal(sig.recordToolResult('a1', { toolName: 'edit', isError: true, errorCode: 'E1' }), true);
  const h1 = sig.render('a1');
  const h1Again = sig.render('a1');
  assert.equal(h1, h1Again);
  assert.ok(Buffer.byteLength(h1, 'utf8') <= MAX_RUNTIME_HINT_BYTES);

  // Cooldown prevents immediate repeat of same kind
  sig.advanceStep('a1', 2);
  assert.equal(sig.render('a1'), '');
  assert.equal(sig.recordToolResult('a1', { toolName: 'edit', isError: true, errorCode: 'E1' }), false);

  // Trigger 2: stale verification (allowed as 2nd hint)
  assert.equal(sig.recordArtifactInvalidated('a1', { label: 'index.html' }), true);
  assert.ok(Buffer.byteLength(sig.render('a1'), 'utf8') <= MAX_RUNTIME_HINT_BYTES);

  // Max 2 per task
  sig.advanceStep('a1', 2 + SAME_KIND_COOLDOWN_STEPS + 1);
  assert.equal(sig.recordHostCompaction('a1', { hasActiveContract: true }), false);
  assert.equal(sig.getHistory('a1').length, MAX_PROACTIVE_HINTS_PER_TASK);
});

test('W5 ProjectMemoryStore: default OFF, HMAC alias, schema rejects secrets/paths, 100 cap, delete/clear epoch bump', async () => {
  const off = new ProjectMemoryStore({ mode: 'off', storageDomain: null });
  assert.equal(off.getStatusString(), 'off');
  assert.equal((await off.ensureOpen()).status, 'off');

  // Validation rejects secrets and absolute paths
  assert.equal(validateMetaRecord(null).ok, false);
  assert.equal(validateFactRecord({
    id: 'f1',
    projectAlias: '0123456789abcdef',
    status: 'verified',
    topic: 'auth',
    summary: 'token sk-1234567890abcdefghijklmnop',
    createdAt: 1,
    expiresAt: 2,
    memoryEpoch: 1,
  }).ok, false);
  assert.equal(validateFactRecord({
    id: 'f2',
    projectAlias: '0123456789abcdef',
    status: 'verified',
    topic: 'path',
    summary: 'read C:\\Users\\secret\\file.txt',
    createdAt: 1,
    expiresAt: 2,
    memoryEpoch: 1,
  }).ok, false);
  assert.equal(validateFactRecord({
    id: 'f3',
    projectAlias: '0123456789abcdef',
    status: 'unverified_hypothesis',
    topic: 'hyp',
    summary: 'guess',
    createdAt: 1,
    expiresAt: 2,
    memoryEpoch: 1,
  }).ok, false);

  // In-memory mock of DSH DomainFacility
  let globalVal = null;
  const tableData = new Map();
  const mockDomain = {
    global: { get: () => globalVal, set: async (v) => { globalVal = v; } },
    table: () => ({
      entries: () => [...tableData.entries()].values(),
      put: async (k, v) => { tableData.set(k, v); },
      delete: async (k) => tableData.delete(k),
    }),
    close: async () => {},
  };
  const store = new ProjectMemoryStore({
    mode: 'project',
    storageDomain: { open: async () => mockDomain },
  });
  const first = await store.recordFact({
    projectRoot: 'C:\\repo\\alpha',
    status: 'refuted',
    topic: 'csv',
    capabilityId: 'gih_csv_parse',
    summary: 'Duplicate ids require latest-rev dedup before summing.',
  });
  assert.equal(first.ok, true);
  assert.match(first.projectAlias, /^[a-f0-9]{16}$/);
  assert.ok(!first.projectAlias.includes('alpha'));

  const recalled = await store.recallOne({ projectRoot: 'C:\\repo\\alpha', query: 'csv' });
  assert.equal(recalled?.id, first.id);
  const crossProject = await store.recallOne({ projectRoot: 'C:\\repo\\beta', query: 'csv' });
  assert.equal(crossProject, null);

  const cleared = await store.clearProject('C:\\repo\\alpha');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.cleared, 1);
  assert.equal(await store.recallOne({ projectRoot: 'C:\\repo\\alpha', query: 'csv' }), null);
});

test('W5 RuntimeStatusTracker: 256 ring buffer, traceTruncated, strict schema & human report', () => {
  const tr = new RuntimeStatusTracker({ enabled: true, maxEntries: 256 });
  for (let i = 0; i < 270; i += 1) {
    tr.recordIntervention('rootA', { kind: 'admission', source: 'edit', actor: 'child1', decision: 'observed', code: 'GIH_WRITE_CONFLICT', evidence: 'observation_only' });
  }
  const snap = tr.buildSnapshot({ rootId: 'rootA', hostVersion: '0.4.0-rc.2', requested: 'observe', effective: 'observe' });
  assert.equal(snap.diagnosticsVersion, 1);
  assert.equal(snap.traceTruncated, true);
  assert.equal(snap.interventions.length, MAX_TRACE_ENTRIES);
  assert.equal(snap.orientation.adapterSaw, null);
  assert.equal(snap.orientation.adoption, null);
  assert.equal(snap.billedExtraTokens, null);
  assert.equal(snap.effectOnQuality, null);
  const human = formatHumanStatus(snap);
  assert.match(human, /What GIH did:/);
  assert.match(human, /Unknown \/ cannot determine causality:/);
});

test('W5 Client UI: v3.4 advanced controls render and validate atomically', async () => {
  let value = { workMode: 'guided', resourcePreference: 'balanced', runtimeIntegration: 'observe', runtimeHints: 'auto', projectMemory: 'off', localTrace: 'session', toolNaming: 'auto' };
  let rev = 1;
  const listeners = new Set();
  const scope = {
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => ({ status: 'ready', writable: true, revision: rev, value }),
    mutate: async (ops, expected) => {
      if (expected !== rev) return false;
      const next = { ...value };
      for (const op of ops) next[op.path[0]] = op.value;
      value = next;
      rev += 1;
      for (const fn of listeners) fn();
      return true;
    },
  };
  const ctrl = new GihWorkModeController(scope);
  const res = await ctrl.updateSettings({ runtimeIntegration: 'protect', projectMemory: 'project' });
  assert.equal(res.ok, true);
  assert.equal(value.runtimeIntegration, 'protect');
  assert.equal(value.projectMemory, 'project');

  const bad = await ctrl.updateSettings({ runtimeIntegration: 'invalid' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'INVALID_RUNTIME_INTEGRATION');

  const html = renderToStaticMarkup(React.createElement(GihWorkModeCard, { React, controller: ctrl, view: 'page' }));
  for (const attr of ['runtimeIntegration', 'runtimeHints', 'projectMemory', 'localTrace', 'toolNaming']) {
    assert.ok(html.includes(`data-gih-setting="${attr}"`), `Missing control for ${attr}`);
  }
  ctrl.dispose();
});

test('W4 relevance: sentence query downweights generic filename index.html while preserving SQLite FTS5 exact lookup', async () => {
  const { createGihRuntime } = await import('../../src/index.js');
  const rt = createGihRuntime(null, { workMode: 'guided' });
  try {
    const pel = rt.awareness.discover({ query: '画一个骑自行车的鹈鹕 SVG 动画，输出为 index.html', view: 'tools', limit: 5 });
    const llama = pel.capabilities.find((c) => c.id === 'km.index.llamaindex');
    assert.notEqual(pel.capabilities[0]?.id, 'km.index.llamaindex', 'Generic index.html must not rank llamaindex #1');
    if (llama) {
      assert.deepEqual(llama.matchReasons, ['format_only'], 'llamaindex must only match format, never generic index stem subtoken');
    }
    const fts = rt.awareness.discover({ query: 'SQLite FTS5', view: 'tools', limit: 5 });
    assert.equal(fts.capabilities[0]?.id, 'km.fts.sqlite_fts5');
  } finally {
    rt.dispose();
  }
});

test('W4 RuntimeSignalTracker: excludes refusals/cancellations and resets on tool success', () => {
  const sig = new RuntimeSignalTracker({ enabled: true });
  sig.advanceStep('r1', 1);
  // Refusals and cancellations must never accumulate toward repeated_failure
  assert.equal(sig.recordToolResult('r1', { toolName: 'edit', isError: true, errorCode: 'GIH_WRITE_CONFLICT' }), false);
  assert.equal(sig.recordToolResult('r1', { toolName: 'edit', isError: true, errorCode: 'USER_DENIED' }), false);
  assert.equal(sig.recordToolResult('r1', { toolName: 'edit', isError: true, errorCode: 'ABORT_ERR', errorName: 'AbortError' }), false);
  assert.equal(sig.render('r1'), '');

  // Two failures + success resets history so a third failure does not fire
  assert.equal(sig.recordToolResult('r1', { toolName: 'edit', isError: true, errorCode: 'ENOENT' }), false);
  assert.equal(sig.recordToolResult('r1', { toolName: 'edit', isError: true, errorCode: 'ENOENT' }), false);
  assert.equal(sig.recordToolResult('r1', { toolName: 'edit', isError: false }), false);
  assert.equal(sig.recordToolResult('r1', { toolName: 'edit', isError: true, errorCode: 'ENOENT' }), false);
  assert.equal(sig.render('r1'), '');
  sig.dispose();
});

test('W5 StorageAdapter recognizes DSH DomainFacility without throwing and ProjectMemoryStore blocks stale epoch writes', async () => {
  const { StorageAdapter } = await import('../../src/storage-adapter.js');
  const fac = { open: async () => ({ global: { get: () => null, set: async () => {} }, table: () => ({ entries: () => [], put: async () => {}, delete: async () => false }), close: async () => {} }) };
  const sa = new StorageAdapter({ ctx: { storage: { domain: fac } } });
  assert.equal(sa.backend, 'dsh-domain-facility');
  assert.equal(sa.domainFacility, fac);

  // Concurrent clear during slow put must abort with MEMORY_EPOCH_STALE
  let globalVal = null;
  let resolvePut;
  const putStarted = new Promise((r) => { resolvePut = r; });
  const putGate = new Promise((r) => {
    setTimeout(r, 25);
  });
  const tableData = new Map();
  const mockDomain = {
    global: { get: () => globalVal, set: async (v) => { globalVal = v; } },
    table: () => ({
      entries: () => [...tableData.entries()].values(),
      put: async (k, v) => { resolvePut(); await putGate; tableData.set(k, v); },
      delete: async (k) => tableData.delete(k),
    }),
    close: async () => {},
  };
  const pm = new ProjectMemoryStore({ mode: 'project', storageDomain: { open: async () => mockDomain } });
  const writePromise = pm.recordFact({ projectRoot: 'C:\\race', status: 'verified', topic: 'race', summary: 'Concurrent write fact.' });
  await putStarted;
  await pm.clearProject('C:\\race');
  const writeRes = await writePromise;
  assert.equal(writeRes.ok, false);
  assert.equal(writeRes.code, 'MEMORY_EPOCH_STALE');
  assert.equal(tableData.size, 0);
  await pm.close();
});

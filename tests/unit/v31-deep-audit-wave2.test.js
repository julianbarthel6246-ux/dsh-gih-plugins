import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OrganizationPlanManager,
  validateV2Plan,
  findTaskDependencyCycle,
  DshCollaborationBridge,
  TopologyEngine,
  SubagentOrchestrator,
  ExperienceStore,
  LightGuard,
  CapabilityRegistry,
  CapabilityAlgebraExecutor,
  StorageAdapter,
  DependencyResolver,
  ORG_ACTION_DESCRIPTORS,
  createGihRuntime,
} from '../../src/index.js';
import { GihWorkModeController, apply as applyClient } from '../../src/client.js';
import { BM25Index } from '../../src/bm25.js';
import { parseCsv } from '../../src/csv.js';
import { canonicalize } from '../../src/canonicalize.js';
import { optionalTools } from '../../src/local-tools.js';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

test('Wave2 Audit 1: OrganizationPlanManager v2 invariants (dependsOn, maxDepth, closed activate, overwrite, revise unknown ID, snapshot/restore opKeys)', () => {
  // Non-array dependsOn must emit INVALID_TASK_DEPENDENCY without throwing
  const badDeps1 = validateV2Plan({
    schemaVersion: 2,
    planId: 'p-bad',
    goal: { objective: 'test' },
    roles: [{ id: 'r1' }],
    tasks: [{ id: 't1', owner: 'r1', dependsOn: 123 }],
  });
  assert.equal(badDeps1.ok, false);
  assert.ok(badDeps1.errors.some((e) => e.code === 'INVALID_TASK_DEPENDENCY'));

  const badDeps2 = validateV2Plan({
    schemaVersion: 2,
    planId: 'p-bad2',
    goal: { objective: 'test' },
    roles: [{ id: 'r1' }],
    tasks: [{ id: 't1', owner: 'r1', dependsOn: 't1' }],
  });
  assert.equal(badDeps2.ok, false);
  assert.ok(badDeps2.errors.some((e) => e.code === 'INVALID_TASK_DEPENDENCY'));
  assert.equal(findTaskDependencyCycle([{ id: 't1', dependsOn: 't1' }]), null);

  // limits.maxDepth must be non-negative integer
  for (const badDepth of [-5, 1.5, 'abc']) {
    const res = validateV2Plan({
      schemaVersion: 2,
      planId: 'p-depth',
      goal: { objective: 'test' },
      roles: [{ id: 'r1' }],
      tasks: [{ id: 't1', owner: 'r1', dependsOn: [] }],
      limits: { maxDepth: badDepth },
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.code === 'INVALID_LIMIT'));
  }

  const mgr = new OrganizationPlanManager();
  const basePlan = {
    schemaVersion: 2,
    planId: 'p1',
    goal: { objective: 'audit' },
    roles: [{ id: 'r1', duty: 'lead' }],
    tasks: [{ id: 't1', owner: 'r1', output: 'report', dependsOn: [] }],
  };
  const sk1 = mgr.sketchPlan(basePlan, { opKey: 'k1' });
  assert.equal(sk1.ok, true);

  // Overwriting existing planId without matching opKey must fail with PLAN_ALREADY_EXISTS
  const overwrite = mgr.sketchPlan({ ...basePlan, goal: { objective: 'clobber' } }, { opKey: 'k2' });
  assert.equal(overwrite.ok, false);
  assert.equal(overwrite.code, 'PLAN_ALREADY_EXISTS');

  // Unknown role/task IDs in revisePlan must fail without bumping revision
  const badRoleRev = mgr.revisePlan({ planId: 'p1', expectedRevision: 1, changes: { updateRoles: [{ id: 'nope', duty: 'x' }] } });
  assert.equal(badRoleRev.ok, false);
  assert.equal(badRoleRev.code, 'ROLE_NOT_FOUND');

  const badTaskRev = mgr.revisePlan({ planId: 'p1', expectedRevision: 1, changes: { updateTasks: [{ id: 'nope', output: 'x' }] } });
  assert.equal(badTaskRev.ok, false);
  assert.equal(badTaskRev.code, 'TASK_NOT_FOUND');
  assert.equal(mgr.getPlan('p1').plan.revision, 1);

  // Snapshot / restore must also snapshot/restore opKeys (no phantom success after rollback)
  const snap = mgr.snapshot();
  const sk2 = mgr.sketchPlan({ ...basePlan, planId: 'p2' }, { opKey: 'k-p2' });
  assert.equal(sk2.ok, true);
  mgr.restore(snap);
  assert.equal(mgr.getPlan('p2'), null);
  const replayAfterRestore = mgr.sketchPlan({ ...basePlan, planId: 'p2' }, { opKey: 'k-p2' });
  assert.equal(replayAfterRestore.ok, true);
  assert.notEqual(mgr.getPlan('p2'), null);

  // Closed plan cannot be resurrected by activatePlan
  const closed = mgr.closePlan({ planId: 'p1' });
  assert.equal(closed.ok, true);
  const resurrect = mgr.activatePlan({ planId: 'p1' });
  assert.equal(resurrect.ok, false);
  assert.equal(resurrect.code, 'PLAN_CLOSED');
});

test('Wave2 Audit 2: DshCollaborationBridge ambiguity clearing, eviction priority, interrupt multi-run, bind conflict & acceptance invariants', () => {
  const bridge = new DshCollaborationBridge({ parentSessionId: 'parent-1' });

  // Ambiguous name clears stale resolvedChildSessionId on unbound receipt
  bridge.observeSubagentStart({ runId: 'run-1', id: 'sess-1', name: 'worker' });
  const rcpt = bridge.observeToolResult({ toolName: 'send_message', callId: 'call-1', args: { agent: 'worker', message: 'hi' }, result: { accepted: true, name: 'worker' } });
  assert.equal(rcpt.resolvedChildSessionId, 'sess-1');
  bridge.observeSubagentStart({ runId: 'run-2', id: 'sess-2', name: 'worker' });
  assert.equal(rcpt.resolvedChildSessionId, null);
  assert.deepEqual(rcpt.correlatedRunIds, []);

  // Interrupt confirmation must wait until ALL active runs for agentName end
  bridge.observeToolResult({ toolName: 'interrupt_agent', callId: 'call-int', args: { agent: 'worker' }, result: { accepted: true, name: 'worker' } });
  bridge.observeSubagentEnd({ runId: 'run-1', id: 'sess-1', name: 'worker', stopReason: 'done' });
  assert.equal(bridge.interruptRequests.get('worker').confirmedStopped, false);
  bridge.observeSubagentEnd({ runId: 'run-2', id: 'sess-2', name: 'worker', stopReason: 'done' });
  assert.equal(bridge.interruptRequests.get('worker').confirmedStopped, true);

  // Assignment binding conflict & deliverable acceptance invariants
  const plan = {
    schemaVersion: 2,
    planId: 'p-col',
    revision: 1,
    goal: { version: 1, objective: 'check' },
    roles: [{ id: 'r1', duty: 'audit' }],
    tasks: [{ id: 't1', owner: 'r1', output: 'sum', dependsOn: [] }],
  };
  const asgn = bridge.prepareAssignment({ plan, taskId: 't1' });
  bridge.observeSubagentStart({ runId: 'run-a', id: 'sess-a', name: 'alpha' });
  bridge.observeSubagentStart({ runId: 'run-b', id: 'sess-b', name: 'beta' });
  const rA = bridge.observeToolResult({ toolName: 'send_message', callId: 'c-a', args: { agent: 'alpha', message: 'go' }, result: { name: 'alpha' } });
  const rB = bridge.observeToolResult({ toolName: 'send_message', callId: 'c-b', args: { agent: 'beta', message: 'go' }, result: { name: 'beta' } });

  const b1 = bridge.bindAssignment({ assignmentId: asgn.assignmentId, receiptRef: rA.receiptRef });
  assert.equal(b1.ok, true);
  const bConflict = bridge.bindAssignment({ assignmentId: asgn.assignmentId, receiptRef: rB.receiptRef });
  assert.equal(bConflict.ok, false);
  assert.equal(bConflict.code, 'CHILD_SESSION_CONFLICT');

  // Cannot accept without explicit passed:true or resultId
  const noPass = bridge.acceptDeliverable({ assignmentId: asgn.assignmentId, checkSummary: 'looks good' });
  assert.equal(noPass.ok, false);
  assert.equal(noPass.code, 'ACCEPTANCE_REQUIRES_EXPLICIT_PASS');
  const noResId = bridge.acceptDeliverable({ assignmentId: asgn.assignmentId, passed: true, checkSummary: 'looks good' });
  assert.equal(noResId.ok, false);
  assert.equal(noResId.code, 'RESULT_ID_REQUIRED');

  // Deliver -> accept -> deliver again (same goalVersion) resets acceptance
  const deliv1 = bridge.recordResultDelivery({ assignmentId: asgn.assignmentId, goalVersion: 1, summary: 'v1', currentPlanGoalVersion: 1 });
  const acc = bridge.acceptDeliverable({ assignmentId: asgn.assignmentId, resultId: deliv1.entry.resultId, passed: true, checkSummary: 'verified v1' });
  assert.equal(acc.ok, true);
  const reDeliv = bridge.recordResultDelivery({ assignmentId: asgn.assignmentId, goalVersion: 1, summary: 'v1-amended', currentPlanGoalVersion: 1 });
  assert.equal(reDeliv.lifecycleState, 'result_received');
});

test('Wave2 Audit 3: TopologyEngine atomic restore, SubagentOrchestrator string key, ORG_ACTION_DESCRIPTORS & downscale_budget', async () => {
  const topo = new TopologyEngine();
  topo.addNode({ id: 'keep', role: 'lead' });
  assert.throws(() => topo.restore({ nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'missing' }] }));
  assert.deepEqual([...topo.nodes.keys()], ['keep']);

  const orch = new SubagentOrchestrator({ guard: new LightGuard() });
  assert.equal(orch.blackboardWrite({ key: 123, value: 'v' }).ok, false);
  assert.ok(ORG_ACTION_DESCRIPTORS.blackboard_write.optional.includes('owner'));

  const rt = createGihRuntime();
  const badDownscale = await rt.organization.handleOrgManage('downscale_budget', { maxActiveTools: 'abc' });
  assert.equal(badDownscale.ok, false);
  assert.equal(badDownscale.code, 'INVALID_DOWNSCALE');
  rt.dispose();
});

test('Wave2 Audit 4: ExperienceStore verification.targetTraceId ref-counting & capacity eviction reverse-link scrub', () => {
  const store = new ExperienceStore({ maxExperiences: 2 });
  const t1 = store.recordTrace({ capabilityId: 'cap_a', capabilityVersion: '1.0', contractHash: 'h1', ok: true, executed: true, action: 'run', observedResult: 'ok' });
  const t2 = store.recordTrace({ capabilityId: 'cap_a', capabilityVersion: '1.0', contractHash: 'h1', ok: true, executed: true, action: 'run2', observedResult: 'ok2' });

  const e1 = store.recordExperience({
    taskContext: 'c1',
    capabilityId: 'cap_a',
    capabilityVersion: '1.0',
    contractHash: 'h1',
    actionDescription: 'a1',
    observedResultDescription: 'r1',
    interpretationDescription: 'i1',
    traceIds: [t1.trace_id],
  });
  const e2 = store.recordExperience({
    taskContext: 'c2',
    capabilityId: 'cap_a',
    capabilityVersion: '1.0',
    contractHash: 'h1',
    actionDescription: 'a2',
    observedResultDescription: 'r2',
    interpretationDescription: 'i2',
    traceIds: [t2.trace_id],
  });
  // Verify e2 using t1 as verification.targetTraceId
  const v = store.updateStatus(e2.id, 'verified', 'independent check passed', {
    verification: { checkerType: 'independent_checker', checkResult: 'passed', targetTraceId: t1.trace_id, assertion: 'independent check passed' },
  });
  assert.equal(v.ok, true);

  // Forgetting e1 must NOT delete t1 because e2.verification.targetTraceId still references t1
  const fg = store.forgetExperience({ id: e1.id });
  assert.equal(fg.ok, true);
  assert.equal(store._traceMap.has(t1.trace_id), true);

  // Eviction scrubs reverse links (supersedesId)
  const store2 = new ExperienceStore({ maxExperiences: 2 });
  const tr = store2.recordTrace({ capabilityId: 'cap_b', capabilityVersion: '1.0', contractHash: 'h2', ok: true, executed: true, action: 'run', observedResult: 'ok' });
  const x1 = store2.recordExperience({ taskContext: 'x1', capabilityId: 'cap_b', capabilityVersion: '1.0', contractHash: 'h2', actionDescription: 'a', observedResultDescription: 'r', interpretationDescription: 'i1', traceIds: [tr.trace_id] });
  const x2 = store2.recordExperience({ taskContext: 'x2', capabilityId: 'cap_b', capabilityVersion: '1.0', contractHash: 'h2', actionDescription: 'a', observedResultDescription: 'r', interpretationDescription: 'i2', traceIds: [tr.trace_id], supersedesId: x1.id, expectedRevision: x1.revision });
  store2.recordExperience({ taskContext: 'x3', capabilityId: 'cap_b', capabilityVersion: '1.0', contractHash: 'h2', actionDescription: 'a', observedResultDescription: 'r', interpretationDescription: 'i3', traceIds: [tr.trace_id], supersedesId: x2.id, expectedRevision: x2.revision });
  assert.equal(store2.experiences.get(x1.id), undefined);
  assert.equal(store2.experiences.get(x2.id).supersedesId, null);
});

test('Wave2 Audit 5: LightGuard bypass fixes, CapabilityRegistry contract hash, BM25 pagination, LocalTools, CSV, Algebra, Storage, Canonicalize', async () => {
  const guard = new LightGuard({ mode: 'balanced' });
  assert.equal(guard.checkToolExecution({ name: 'read', args: { path: '.ssh/id_rsa' } }).kind, 'deny');
  assert.equal(guard.checkToolExecution({ name: 'read', args: { path: '/home/u/.credentials.yaml ' } }).kind, 'deny');
  assert.equal(guard.checkToolExecution({ name: 'read', args: { path: '%2essh/id_rsa' } }).kind, 'deny');

  // Contract hash detects side_effects escalation
  const reg = new CapabilityRegistry();
  reg.register({ id: 't_drift', name: 't_drift', version: '1.0.0', side_effects: 'compute-only', interface: { inputSchema: { type: 'object' } } });
  const beforeHash = reg.get('t_drift').contract_hash;
  reg.register({ id: 't_drift', name: 't_drift', version: '1.0.0', side_effects: 'destructive', interface: { inputSchema: { type: 'object' } } });
  assert.notEqual(reg.get('t_drift').contract_hash, beforeHash);
  assert.equal(reg.get('t_drift').hash_drifted, true);

  // BM25 searchPage limit <= 0 must not loop infinitely
  const bm = new BM25Index();
  bm.addDocument('d1', 'alpha beta');
  bm.addDocument('d2', 'alpha gamma');
  const page0 = bm.searchPage('alpha', { limit: 0 });
  assert.equal(page0.hasMore, false);
  assert.equal(page0.nextOffset, null);

  // Local tools fixes
  const byName = new Map(optionalTools.map((t) => [t.name, t]));
  await assert.rejects(() => byName.get('gih_unit_convert').execute({ input: { value: 1e308, from: 'km', to: 'mm' } }));
  const md = await byName.get('gih_markdown_outline').execute({ input: { text: '```md\n[ignored](https://x.com)\n```\n[real](https://y.com)' } });
  assert.equal(md.linkCount, 1);
  const diff = await byName.get('gih_text_diff').execute({ input: { before: 'a\na\nb', after: 'a' } });
  assert.equal(diff.removed, 2);
  assert.equal(diff.unchanged, 1);
  await assert.rejects(() => byName.get('gih_text_diff').execute({ input: { before: 'a' } }));
  const jq = await byName.get('gih_json_query').execute({ input: { rows: [{ v: 2 }, { v: undefined }, { v: 1 }], sortBy: 'v', order: 'asc' } });
  assert.deepEqual(jq.rows.map((r) => r.v), [1, 2, undefined]);
  const ga = await byName.get('gih_graph_analyze').execute({ input: { nodes: ['a', 'a'], edges: [['a', 'a'], ['a', 'missing']] } });
  assert.equal(ga.nodeCount, 1);
  assert.equal(ga.edgeCount, 1);

  // CSV -0 normalization
  assert.equal(Object.is(parseCsv('n\n-0').rows[0].n, 0), true);

  // Algebra invalid loop/timeout config
  const alg = new CapabilityAlgebraExecutor({ registry: reg, invoker: async () => ({ ok: true }) });
  const badLoop = await alg.execute({ op: 'loop', maxIterations: NaN, body: { op: 'call', tool: 'x' } });
  assert.equal(badLoop.ok, false);
  const badTimeout = await alg.execute({ op: 'timeout', timeoutMs: -5, step: { op: 'call', tool: 'x' } });
  assert.equal(badTimeout.ok, false);

  // StorageAdapter dsh-storage-domain prefix filtering
  const storage = new StorageAdapter({ ctx: { storageDomain: { get: async () => null, set: async () => {}, delete: async () => {}, list: async () => ['ns1:a', 'ns2:b'] } } });
  assert.deepEqual(await storage.list('ns1'), ['a']);

  // DependencyResolver strict enabled === true
  const depRes = new DependencyResolver({ registry: reg });
  reg.register({ id: 't_en', name: 't_en', state: { installed: true, enabled: 'yes', authorized: true } });
  assert.equal(depRes.checkReadiness('t_en').ready, false);

  // Canonicalize Date/RegExp
  assert.notEqual(
    JSON.stringify(canonicalize({ d: new Date('2026-01-01T00:00:00Z') })),
    JSON.stringify(canonicalize({ d: new Date('2027-01-01T00:00:00Z') }))
  );
});

test('Wave2 Audit 6: GihWorkModeController mid-save stability, explicit conflict code, LIFO dispose & CLI --layer/--offset', async () => {
  // 1. Mid-save _syncFromScope does not clobber selected/revision
  let resolveSet;
  let listener;
  let currentSnap = { value: { workMode: 'autonomous' }, revision: 1, writable: true };
  const scope = {
    getSnapshot: () => currentSnap,
    subscribe: (fn) => { listener = fn; return () => {}; },
    set: () => new Promise((r) => { resolveSet = r; }),
  };
  const ctrl = new GihWorkModeController(scope);
  const savePromise = ctrl.selectMode('assisted');
  assert.equal(ctrl.state.saving, true);
  currentSnap = { value: { workMode: 'guided' }, revision: 2, writable: true };
  listener();
  assert.equal(ctrl.state.revision, 1);
  assert.equal(ctrl.state.selected, 'autonomous');
  resolveSet({ value: { workMode: 'assisted' }, revision: 2, writable: true });
  currentSnap = { value: { workMode: 'assisted' }, revision: 2, writable: true };
  await savePromise;
  ctrl.dispose();

  // 2. Non-conflict error containing word 'revision' is NOT misclassified as REVISION_CONFLICT
  const ctrl2 = new GihWorkModeController({
    getSnapshot: () => ({ value: { workMode: 'autonomous' }, revision: 1, writable: true }),
    set: async () => { throw Object.assign(new Error('Invalid revision format'), { code: 'INVALID_REQUEST' }); },
  });
  const errRes = await ctrl2.selectMode('assisted');
  assert.equal(errRes.ok, false);
  assert.equal(ctrl2.state.errorCode, 'INVALID_REQUEST');
  assert.equal(ctrl2.state.status, 'error');
  ctrl2.dispose();

  // 3. LIFO dispose order in client apply()
  const order = [];
  const disposeClient = applyClient({
    locale: { register: () => () => order.push('locale') },
    slots: { inject: () => () => order.push('devtools') },
  });
  disposeClient();
  assert.deepEqual(order, ['devtools', 'locale']);

  // 4. CLI space-separated --layer and --offset
  const cliOut = execFileSync(process.execPath, [join(ROOT, 'bin/gih-dsh.mjs'), 'knowledge', '--layer', 'form', '--offset', '0', '--limit', '2', '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(cliOut);
  assert.equal(parsed.layer, 'form');
  assert.equal(parsed.results.length, 2);
});

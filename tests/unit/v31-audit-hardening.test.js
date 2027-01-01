import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveMode } from '../../src/work-mode.js';
import { CLIENT_LOCALES, GihWorkModeController } from '../../src/client.js';
import { DshCollaborationBridge, probeHostCollaborationCapabilities } from '../../src/dsh-collaboration.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import { ExperienceStore } from '../../src/experience-store.js';
import { CapabilityRegistry } from '../../src/capability-registry.js';
import { CapabilityAwareness } from '../../src/capability-awareness.js';
import { CapabilityLearning } from '../../src/capability-learning.js';

test('Audit Fix 1: resolveMode unwraps volatile registerSkills ref in autonomous/single mode', () => {
  const volatileTrue = { get: () => true };
  const mode = resolveMode({ workMode: 'autonomous', registerSkills: volatileTrue });
  assert.equal(mode.workMode, 'autonomous');
  assert.equal(mode.effectiveBootstrapMode, 'single');
  assert.equal(mode.skillPolicy.registerSkills, true);
});

test('Audit Fix 2: GihWorkModeController prevents out-of-order double-click clobbering and honors bound locale translator', async () => {
  let state = { value: { workMode: 'guided' }, revision: 1, writable: true };
  const pendingResolvers = [];

  const scope = {
    getSnapshot: () => ({ ...state, value: { ...state.value } }),
    set: (_key, val) =>
      new Promise((resolve) => {
        pendingResolvers.push({ val, resolve });
      }),
    subscribe: () => () => {},
  };

  const enT = (k) => CLIENT_LOCALES.en[k] ?? k;
  const ctrl = new GihWorkModeController(scope, { t: enT });

  // Fire two rapid clicks before first settles
  const p1 = ctrl.selectMode('autonomous');
  const p2 = ctrl.selectMode('assisted');
  assert.equal(pendingResolvers.length, 2);

  // Resolve #2 BEFORE #1 (out-of-order network/host completion)
  state = { value: { workMode: 'assisted' }, revision: 2, writable: true };
  pendingResolvers[1].resolve({ ok: true, value: { workMode: 'assisted' }, revision: 2 });
  const r2 = await p2;
  assert.equal(r2.ok, true);
  assert.equal(ctrl.getSnapshot().selected, 'assisted');

  // Now #1 settles late — must be discarded as superseded without clobbering 'assisted'
  pendingResolvers[0].resolve({ ok: true, value: { workMode: 'autonomous' }, revision: 3 });
  const r1 = await p1;
  assert.equal(r1.ok, false);
  assert.equal(r1.superseded, true);
  assert.equal(ctrl.getSnapshot().selected, 'assisted');

  // Verify English locale notice on read-only scope (no hardcoded Chinese)
  const roCtrl = new GihWorkModeController({ getSnapshot: () => ({ value: {}, writable: false }) }, { t: enT });
  const roRes = await roCtrl.selectMode('autonomous');
  assert.equal(roRes.ok, false);
  assert.equal(roRes.error, CLIENT_LOCALES.en.readOnlyNotice);
  ctrl.dispose();
  roCtrl.dispose();
});

test('Audit Fix 3: DshCollaborationBridge receipt binding, duplicate callId immutability, out-of-order end->start, goalVersion acceptance reset & parent-session self-check', () => {
  const bridge = new DshCollaborationBridge({ parentSessionId: 'sess_parent' });
  const planMgr = new OrganizationPlanManager();
  const sketched = planMgr.sketchPlan({
    schemaVersion: 2,
    planId: 'plan_audit',
    goal: { version: 1, objective: 'Audit CSV', constraints: [], acceptance: ['sum=183'] },
    roles: [
      { id: 'worker_a', duty: 'Compute sum A', binding: 'subagent' },
      { id: 'worker_b', duty: 'Compute sum B', binding: 'subagent' },
    ],
    relations: [{ id: 'rel_1', from: 'worker_a', to: 'worker_b', kind: 'reviews' }],
    tasks: [
      { id: 't1', owner: 'worker_a', output: 'sum A' },
      { id: 't2', owner: 'worker_b', output: 'sum B' },
    ],
  });
  assert.equal(sketched.ok, true);

  const caps = probeHostCollaborationCapabilities(['subagent', 'send_message']);
  const a1 = bridge.prepareAssignment({ plan: sketched.plan, taskId: 't1', hostCapabilities: caps });
  const a2 = bridge.prepareAssignment({ plan: sketched.plan, taskId: 't2', hostCapabilities: caps });

  // Out-of-order: observeSubagentEnd arrives BEFORE observeSubagentStart
  const endRec = bridge.observeSubagentEnd({ runId: 'run_1', id: 'sess_child_1', name: 'alpha', stopReason: 'completed' });
  assert.equal(endRec.state, 'ended');
  // Name resolution must already work
  assert.equal(bridge.nameToSessionIds.get('alpha')?.has('sess_child_1'), true);

  // Late start must NOT revert ended -> started
  const lateStart = bridge.observeSubagentStart({ runId: 'run_1', id: 'sess_child_1', name: 'alpha' });
  assert.equal(lateStart.state, 'ended');

  // Observe receipt & verify duplicate callId is immutable
  const rcpt1 = bridge.observeToolResult({
    toolName: 'subagent',
    callId: 'call_dup',
    result: { kind: 'activation', name: 'alpha' },
    isError: false,
  });
  const rcpt1Replay = bridge.observeToolResult({
    toolName: 'subagent',
    callId: 'call_dup',
    result: { kind: 'activation', name: 'spoofed' },
    isError: true,
  });
  assert.equal(rcpt1Replay, rcpt1);
  assert.equal(rcpt1.agentName, 'alpha');
  assert.equal(rcpt1.isError, false);

  // Before binding, rcpt1 is in unmatchedReceipts (and has no phantom runId: undefined)
  const stBefore = bridge.getStatusForPlan(planMgr.getPlan('plan_audit'), { hostCapabilities: caps });
  assert.equal(stBefore.unmatchedReceipts.length, 1);
  assert.equal('runId' in stBefore.unmatchedReceipts[0], false);
  assert.deepEqual(stBefore.unmatchedReceipts[0].correlatedRunIds, ['run_1']);

  // Bind rcpt1 to a1 -> disappears from unmatchedReceipts
  const b1 = bridge.bindAssignment({ assignmentId: a1.assignmentId, receiptRef: rcpt1.receiptRef });
  assert.equal(b1.ok, true);
  assert.equal(b1.childSessionId, 'sess_child_1');
  const stAfter = bridge.getStatusForPlan(planMgr.getPlan('plan_audit'), { hostCapabilities: caps });
  assert.equal(stAfter.unmatchedReceipts.length, 0);

  // Double-binding same receipt to a different assignment is rejected
  const doubleBind = bridge.bindAssignment({ assignmentId: a2.assignmentId, receiptRef: rcpt1.receiptRef });
  assert.equal(doubleBind.ok, false);
  assert.equal(doubleBind.code, 'RECEIPT_ALREADY_BOUND');

  // Accept v1 deliverable, then bump goal to v2 -> v2 deliverable must reset accepted -> result_received
  const d1 = bridge.recordResultDelivery({ assignmentId: a1.assignmentId, goalVersion: 1, currentPlanGoalVersion: 1, summary: 'sum=183' });
  assert.equal(d1.ok, true);
  const acc1 = bridge.acceptDeliverable({ assignmentId: a1.assignmentId, resultId: d1.entry.resultId, passed: true, verifiedBy: 'lead', checkSummary: 'verified 183', goalVersion: 1 });
  assert.equal(acc1.ok, true);
  assert.equal(acc1.lifecycleState, 'accepted');

  // Future goalVersion > active rejected; non-integer rejected
  const futureRes = bridge.recordResultDelivery({ assignmentId: a1.assignmentId, goalVersion: 3, currentPlanGoalVersion: 2, summary: 'future' });
  assert.equal(futureRes.ok, false);
  assert.equal(futureRes.code, 'FUTURE_GOAL_VERSION');

  const nanRes = bridge.recordResultDelivery({ assignmentId: a1.assignmentId, goalVersion: Number.NaN, currentPlanGoalVersion: 2, summary: 'nan' });
  assert.equal(nanRes.ok, false);
  assert.equal(nanRes.code, 'INVALID_GOAL_VERSION');

  // Valid v2 deliverable resets stale v1 accepted state
  const d2 = bridge.recordResultDelivery({ assignmentId: a1.assignmentId, goalVersion: 2, currentPlanGoalVersion: 2, summary: 'sum=143' });
  assert.equal(d2.ok, true);
  assert.equal(d2.lifecycleState, 'result_received');
  assert.equal(bridge.assignments.get(a1.assignmentId).acceptance, null);

  // Parent-session self-check detection
  bridge.observeSubagentStart({ runId: 'run_parent_reuse', id: 'sess_parent', name: 'beta' });
  const rcpt2 = bridge.observeToolResult({ toolName: 'subagent', callId: 'call_2', result: { kind: 'activation', name: 'beta' } });
  bridge.bindAssignment({ assignmentId: a2.assignmentId, receiptRef: rcpt2.receiptRef });
  const stSelf = bridge.getStatusForPlan(planMgr.getPlan('plan_audit'), { hostCapabilities: caps });
  assert.equal(stSelf.independence.observed, 'shared_identity_self_check');
  assert.ok(stSelf.independence.sharedIdentityRoles.some((s) => s.sessionId === 'sess_parent'));
});

test('Audit Fix 4: OrganizationPlanManager bounds opKeys and rejects duplicate dissent IDs', () => {
  const mgr = new OrganizationPlanManager();
  const base = {
    schemaVersion: 2,
    planId: 'plan_dissent',
    goal: { version: 1, objective: 'Test dissents' },
    roles: [{ id: 'lead', duty: 'Lead', binding: 'self' }],
    relations: [],
    tasks: [{ id: 't1', owner: 'lead', output: 'out' }],
  };
  const s = mgr.sketchPlan(base);
  assert.equal(s.ok, true);

  const r1 = mgr.revisePlan({
    planId: 'plan_dissent',
    expectedRevision: 1,
    changes: { addDissent: { id: 'dis_custom', authorRole: 'lead', summary: 'First dissent' } },
  });
  assert.equal(r1.ok, true);

  const rDup = mgr.revisePlan({
    planId: 'plan_dissent',
    expectedRevision: 2,
    changes: { addDissent: { id: 'dis_custom', authorRole: 'lead', summary: 'Duplicate ID' } },
  });
  assert.equal(rDup.ok, false);
  assert.equal(rDup.code, 'DUPLICATE_DISSENT_ID');

  // opKeys cap enforcement (256 max)
  for (let i = 0; i < 270; i++) {
    mgr._saveOpKey('sketch_org', `p_${i}`, `k_${i}`, { i }, { ok: true });
  }
  assert.equal(mgr.opKeys.size, 256);
});

test('Audit Fix 5: ExperienceStore blocks cross-contract verification and CapabilityLearning partitions stale vs counterexample_warnings', () => {
  const store = new ExperienceStore();
  const trV1 = store.recordTrace({
    capabilityId: 'custom_tool',
    capabilityVersion: '1.0.0',
    contractHash: 'hash_v1',
    executed: true,
    execution_ok: true,
    summary: 'v1 ok',
  });
  const trV2 = store.recordTrace({
    capabilityId: 'custom_tool',
    capabilityVersion: '2.0.0',
    contractHash: 'hash_v2',
    executed: true,
    execution_ok: true,
    summary: 'v2 ok',
  });

  const rec = store.recordExperience({
    capabilityId: 'custom_tool',
    capabilityVersion: '1.0.0',
    contractHash: 'hash_v1',
    taskContext: 'verify v1',
    actionDescription: 'run custom_tool',
    observedResultDescription: 'returned v1 result',
    interpretationDescription: 'works on v1',
    traceIds: [trV1.trace_id],
  });

  // Attempting to verify v1 experience using a v2 trace must be rejected
  const expId = rec.id ?? rec.experience?.id;
  const badVerify = store.updateStatus(expId, 'verified', 'mismatched contract', {
    verification: {
      checkerType: 'independent_checker',
      targetTraceId: trV2.trace_id,
      assertion: 'contract v2 trace',
      checkResult: 'passed',
    },
  });
  assert.equal(badVerify.ok, false);
  assert.equal(badVerify.code, 'VERIFICATION_CONTRACT_MISMATCH');

  // Stale refuted experience belongs ONLY in stale_experiences, not double-counted in counterexample_warnings
  const trCe = store.recordTrace({
    capabilityId: 'custom_tool',
    capabilityVersion: '1.0.0',
    contractHash: 'hash_v1',
    executed: true,
    execution_ok: true,
    summary: 'counterexample',
  });
  store.refuteExperience({ id: expId, counterexampleTraceId: trCe.trace_id, conflictBasis: 'fails on edge input' });

  const registry = new CapabilityRegistry({ lazy: true });
  registry.register({
    id: 'custom_tool',
    name: 'custom_tool',
    kind: 'local',
    binding: 'optional',
    version: '2.0.0',
    contract_hash: 'hash_v2',
    description: 'v2 tool',
    state: { installed: true, enabled: true, authorized: true, visible: true },
  });
  const awareness = new CapabilityAwareness(registry);
  const learning = new CapabilityLearning({ registry, awareness, experience: store });
  const packet = learning.getLearningPacket('custom_tool');
  assert.equal(packet.stale_experiences.length, 1);
  assert.equal(packet.counterexample_warnings.length, 0);
  assert.equal(packet.active_experiences.length, 0);

  store.dispose();
  assert.equal(store.forgottenIds.size, 0);
});

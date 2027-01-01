/**
 * v3.1.0-rc.2 Independent Review Regression Suite
 *
 * Covers every blocker and edge case identified in the independent rc.1 review:
 * - M3: Real React rendering of GihWorkModeCard (summary + page views) and real DSH ConfigForm
 *       mutate(ops, expectedRevision) => Promise<boolean>, 2-arg set(field, value), conflict, discard, unload.
 * - R3: Strict unique identity intersection on bindAssignment (caller childSessionId never overrides
 *       receipt.resolvedChildSessionId; concurrent A/B, event-first, end-first, same-name multi-turn,
 *       cross-plan/revision mismatch, atomic state invariance on rejection).
 * - R4: Single-result acceptance requiring explicit resultId, explicit passed:true, active goalVersion
 *       & planRevision, non-closed plan, provenance verification (self_report / self_check / independent_verification),
 *       conflicting 183 vs 143 rejection, duplicate acceptance rejection, and traceable acceptanceHistory.
 * - E1: Machine-verifiable contradiction gate on refuteExperience (version change -> scope_changed/stale,
 *       text-only conflictBasis -> challenge downgrade, caller-fabricated check rejected, positive contradiction
 *       on host-recorded trace e.g. "苹果香蕉" expected 2 items vs actual 1 item -> refuted).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Context } from '@deepseek-ai/cordis';
import {
  apply as applyClient,
  GihWorkModeController,
  GihWorkModeCard,
  CLIENT_LOCALES,
} from '../../src/client.js';
import { WORK_MODE_VALUES } from '../../src/work-mode.js';
import { DshCollaborationBridge, probeHostCollaborationCapabilities } from '../../src/dsh-collaboration.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import { OrganizationInterface } from '../../src/organization-interface.js';
import { ExperienceStore } from '../../src/experience-store.js';

function createRealDshConfigForm({
  initial = { workMode: 'guided' },
  revision = 1,
  readOnly = false,
  mutateBehavior = null,
} = {}) {
  let value = { ...initial };
  let rev = revision;
  const listeners = new Set();
  const notify = () => {
    for (const fn of listeners) fn();
  };
  let saved = { ...initial };

  const form = {
    getSnapshot() {
      return {
        status: 'ready',
        value,
        revision: rev,
        writable: !readOnly,
        ambiguous: false,
      };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set(field, nextVal) {
      if (readOnly) throw new Error('Read-only form');
      value = { ...value, [field]: nextVal };
      notify();
    },
    async mutate(ops, expectedRevision) {
      if (typeof mutateBehavior === 'function') {
        return mutateBehavior({
          ops,
          expectedRevision,
          value,
          rev,
          setRev: (r) => { rev = r; },
          setValue: (v) => { value = v; },
          notify,
        });
      }
      if (readOnly) throw new Error('Read-only form');
      if (expectedRevision !== undefined && expectedRevision !== rev) {
        return false;
      }
      for (const op of ops) {
        if (op.op === 'set' && Array.isArray(op.path) && op.path.length === 1) {
          value = { ...value, [op.path[0]]: op.value };
        }
      }
      saved = { ...value };
      rev += 1;
      notify();
      return true;
    },
    discard() {
      value = { ...saved };
      notify();
    },
    retry() {
      notify();
    },
    get currentValue() {
      return value;
    },
    get currentRevision() {
      return rev;
    },
  };
  return form;
}

// =============================================================================
// M3: Real React rendering + Real DSH ConfigForm contract
// =============================================================================

test('M3: GihWorkModeCard renders real React elements in summary and page views with accessible radiogroup', () => {
  const form = createRealDshConfigForm({ initial: { workMode: 'guided' }, revision: 3 });
  const ctrl = new GihWorkModeController(form);
  const tZh = (k) => CLIENT_LOCALES.zh[k] ?? k;

  const summaryEl = React.createElement(GihWorkModeCard, { controller: ctrl, view: 'summary', t: tZh });
  assert.equal(React.isValidElement(summaryEl), true);
  const summaryHtml = renderToStaticMarkup(summaryEl);
  assert.ok(summaryHtml.includes('data-gih-mode="guided"'));
  assert.ok(summaryHtml.includes('引导'));
  assert.ok(summaryHtml.includes('data-gih-view="summary"'));

  const pageEl = React.createElement(GihWorkModeCard, { controller: ctrl, view: 'page', t: tZh });
  assert.equal(React.isValidElement(pageEl), true);
  const pageHtml = renderToStaticMarkup(pageEl);
  assert.ok(pageHtml.includes('role="radiogroup"'));
  assert.ok(pageHtml.includes('data-gih-view="page"'));
  for (const mode of WORK_MODE_VALUES) {
    assert.ok(pageHtml.includes(`value="${mode}"`), `missing radio option ${mode}`);
  }
  assert.ok(pageHtml.includes('checked=""'), 'active mode radio must be checked');
});

test('M3: GihWorkModeController uses real DSH ConfigForm mutate(ops, expectedRevision) => boolean, handles conflict, discard, and unload', async () => {
  const seenCalls = [];
  const form = createRealDshConfigForm({
    initial: { workMode: 'guided' },
    revision: 5,
    mutateBehavior: async ({ ops, expectedRevision, value, rev, setRev, setValue, notify }) => {
      seenCalls.push({ ops, expectedRevision });
      if (expectedRevision !== rev) return false;
      setValue({ ...value, [ops[0].path[0]]: ops[0].value });
      setRev(rev + 1);
      notify();
      return true;
    },
  });

  const ctrl = new GihWorkModeController(form);
  const snap1 = ctrl.getSnapshot();
  const snap2 = ctrl.getSnapshot();
  assert.strictEqual(snap1, snap2, 'getSnapshot() must be referentially stable for useSyncExternalStore');

  const ok = await ctrl.selectMode('autonomous');
  assert.equal(ok.ok, true);
  assert.equal(ctrl.getSnapshot().status, 'saved');
  assert.equal(ok.workMode, 'autonomous');
  assert.equal(seenCalls.length, 1);
  assert.deepEqual(seenCalls[0].ops, [{ op: 'set', path: ['workMode'], value: 'autonomous' }]);
  assert.equal(seenCalls[0].expectedRevision, 5);
  assert.equal(form.currentValue.workMode, 'autonomous');
  assert.equal(form.currentRevision, 6);

  // Simulate concurrent revision conflict (mutate returns false without throwing)
  const conflictForm = createRealDshConfigForm({
    initial: { workMode: 'guided' },
    revision: 2,
    mutateBehavior: async () => false,
  });
  const conflictCtrl = new GihWorkModeController(conflictForm);
  const conflictRes = await conflictCtrl.selectMode('assisted');
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.code, 'WRITE_REJECTED');
  assert.equal(conflictCtrl.getSnapshot().status, 'error');

  const tZh = (k) => CLIENT_LOCALES.zh[k] ?? k;
  const conflictHtml = renderToStaticMarkup(
    React.createElement(GihWorkModeCard, { controller: conflictCtrl, view: 'page', t: tZh })
  );
  assert.ok(conflictHtml.includes('role="alert"'));

  // Discard resets status back to idle
  conflictCtrl.discard();
  assert.equal(conflictCtrl.getSnapshot().status, 'idle');

  // Read-only renders disabled radios & notice
  const roForm = createRealDshConfigForm({ initial: { workMode: 'assisted' }, readOnly: true });
  const roCtrl = new GihWorkModeController(roForm);
  const tEn = (k) => CLIENT_LOCALES.en[k] ?? k;
  const roHtml = renderToStaticMarkup(
    React.createElement(GihWorkModeCard, { controller: roCtrl, view: 'page', t: tEn })
  );
  assert.ok(roHtml.includes('disabled=""'));

  // Cordis client apply registers the real React component on DSH's keyed
  // plugins.bundle.config slot (summary + page) and cleans up on dispose.
  const ctx = new Context();
  const registered = [];
  ctx.provide('configForms', {
    get: () => form,
    whileServed: (_ids, fn) => fn(),
  });
  ctx.provide('slots', {
    inject: (_name, fn) => fn(),
    register: (def, Component) => {
      const entry = { def, Component };
      registered.push(entry);
      return () => {
        const idx = registered.indexOf(entry);
        if (idx >= 0) registered.splice(idx, 1);
      };
    },
  });
  const fiber = ctx.plugin(applyClient, {});
  await fiber;
  assert.equal(registered.length, 1);
  const { def, Component } = registered[0];
  assert.equal(typeof Component, 'function');
  assert.equal(def.name, 'plugins.bundle.config');
  assert.equal(def.key, '@gih-dsh/bundle');
  assert.ok(!('id' in def) && !('order' in def) && !('label' in def));
  const injected = def.inject();
  const renderedSlotSummary = renderToStaticMarkup(React.createElement(Component, { ...injected, view: 'summary' }));
  assert.ok(renderedSlotSummary.includes('data-gih-view="summary"'));
  const renderedSlotPage = renderToStaticMarkup(React.createElement(Component, { ...injected, view: 'page' }));
  assert.ok(renderedSlotPage.includes('role="radiogroup"'));

  await ctx.fiber.dispose();
  assert.equal(registered.length, 0, 'unload must dispose plugins.bundle.config slot registration');
});

// =============================================================================
// R3: Strict unique identity intersection on bindAssignment
// =============================================================================

test('R3: bindAssignment enforces strict identity intersection and atomic state invariance on failure', () => {
  const pm = new OrganizationPlanManager();
  const bridge = new DshCollaborationBridge({ parentSessionId: 'parent_1' });
  const hostCaps = probeHostCollaborationCapabilities(['subagent']);

  const plan = pm.sketchPlan({
    schemaVersion: 2,
    goal: { objective: '并发双子代理绑定验证' },
    roles: [
      { id: 'worker_a', duty: '处理 A' },
      { id: 'worker_b', duty: '处理 B' },
    ],
    relations: [],
    tasks: [
      { id: 'ta', owner: 'worker_a', output: 'A 结果' },
      { id: 'tb', owner: 'worker_b', output: 'B 结果' },
    ],
  });
  pm.activatePlan({ planId: plan.planId });
  const activePlan = pm.plans.get(plan.planId).plan;
  const asgnA = bridge.prepareAssignment({ plan: activePlan, taskId: 'ta', hostCapabilities: hostCaps });
  const asgnB = bridge.prepareAssignment({ plan: activePlan, taskId: 'tb', hostCapabilities: hostCaps });

  // Case 1: Concurrent A & B; start arrives BEFORE tool result (event-first)
  bridge.observeSubagentStart({ runId: 'run_a1', id: 'child_a', parentSessionId: 'parent_1', name: 'agent_a' });
  bridge.observeSubagentStart({ runId: 'run_b1', id: 'child_b', parentSessionId: 'parent_1', name: 'agent_b' });
  const rcptA = bridge.observeToolResult({
    toolName: 'subagent',
    callId: 'call_a1',
    result: { kind: 'activation', name: 'agent_a' },
    parentSessionId: 'parent_1',
  });
  const rcptB = bridge.observeToolResult({
    toolName: 'subagent',
    callId: 'call_b1',
    result: { kind: 'activation', name: 'agent_b' },
    parentSessionId: 'parent_1',
  });

  // Attempting to cross-bind rcptA with child_b MUST fail atomically without mutating assignment or receipt
  const crossFail = bridge.bindAssignment({
    assignmentId: asgnA.assignmentId,
    receiptRef: rcptA.receiptRef,
    childSessionId: 'child_b',
  });
  assert.equal(crossFail.ok, false);
  assert.equal(crossFail.code, 'IDENTITY_MISMATCH');

  // Verify zero partial mutation: receipt still unbound, assignment still planned, subsequent clean bind succeeds!
  assert.equal(bridge.receipts.get(rcptA.receiptRef).boundAssignmentId, null);
  assert.equal(bridge.assignments.get(asgnA.assignmentId).lifecycleState, 'planned');
  assert.equal(bridge.assignments.get(asgnA.assignmentId).childSessionId, null);

  // Attempting cross-plan or wrong-revision bind fails atomically
  const planFail = bridge.bindAssignment({
    assignmentId: asgnA.assignmentId,
    receiptRef: rcptA.receiptRef,
    planId: 'wrong_plan',
  });
  assert.equal(planFail.ok, false);
  assert.equal(planFail.code, 'PLAN_MISMATCH');

  // Attempting mismatched runId (run_b1 with rcptA) fails atomically
  const runFail = bridge.bindAssignment({
    assignmentId: asgnA.assignmentId,
    receiptRef: rcptA.receiptRef,
    runId: 'run_b1',
  });
  assert.equal(runFail.ok, false);
  assert.equal(runFail.code, 'IDENTITY_MISMATCH');

  // Clean bind for A and B succeeds
  const okA = bridge.bindAssignment({ assignmentId: asgnA.assignmentId, receiptRef: rcptA.receiptRef });
  const okB = bridge.bindAssignment({ assignmentId: asgnB.assignmentId, receiptRef: rcptB.receiptRef });
  assert.equal(okA.ok, true);
  assert.equal(okA.childSessionId, 'child_a');
  assert.equal(okB.ok, true);
  assert.equal(okB.childSessionId, 'child_b');

  // Case 2: End-first (rapid completion where subagent/end arrives without prior start)
  bridge.observeSubagentEnd({ runId: 'run_fast', id: 'child_fast', parentSessionId: 'parent_1', name: 'fast_worker', stopReason: 'stop' });
  const rcptFast = bridge.observeToolResult({
    toolName: 'subagent',
    callId: 'call_fast',
    result: { kind: 'activation', name: 'fast_worker' },
    parentSessionId: 'parent_1',
  });
  assert.equal(rcptFast.resolvedChildSessionId, 'child_fast');

  // Case 3: Same-name multi-turn reuse (ambiguous name mapped to 2 distinct child sessions)
  bridge.observeSubagentStart({ runId: 'run_dup_1', id: 'child_dup_1', parentSessionId: 'parent_1', name: 'reused_name' });
  bridge.observeSubagentStart({ runId: 'run_dup_2', id: 'child_dup_2', parentSessionId: 'parent_1', name: 'reused_name' });
  const rcptDup = bridge.observeToolResult({
    toolName: 'subagent',
    callId: 'call_dup',
    result: { kind: 'activation', name: 'reused_name' },
    parentSessionId: 'parent_1',
  });
  assert.equal(rcptDup.resolvedChildSessionId, null, 'ambiguous same-name sessions must NOT guess');
});

// =============================================================================
// R4: Single-result acceptance, provenance, conflicting 183 vs 143, closed plan
// =============================================================================

test('R4: acceptDeliverable requires unique resultId, explicit passed:true, active version, and verification provenance', () => {
  const org = new OrganizationInterface({ registry: { list: () => [] } });
  const sketch = org.handleOrgManage('sketch_org', {
    schemaVersion: 2,
    goal: { objective: '订单对账（保留全部行）', acceptance: ['双人核对一致'] },
    roles: [
      { id: 'exec_1', duty: '求和' },
      { id: 'reviewer', duty: '独立复核' },
    ],
    relations: [{ relationId: 'r1', from: 'reviewer', to: 'exec_1', kind: 'reviews' }],
    tasks: [{ id: 't1', owner: 'exec_1', output: '总金额' }],
  });
  assert.equal(sketch.ok, true);
  org.handleOrgManage('activate_org', { planId: sketch.planId });
  const prep = org.handleOrgManage('prepare_assignment', { planId: sketch.planId, taskId: 't1' });
  assert.equal(prep.ok, true);

  // Before binding any host execution, deliverables are draft_only
  const dDraft = org.handleOrgManage('record_deliverable', { assignmentId: prep.assignmentId, goalVersion: 1, summary: 'draft-only' });
  assert.equal(dDraft.entry.status, 'draft_only');

  // Bind a real observed host run so subsequent deliverables have external evidence
  org.collaboration.observeSubagentStart({ runId: 'run_exec_1', id: 'child_exec_1', parentSessionId: 'p1', name: 'exec_1' });
  const rcptExec = org.collaboration.observeToolResult({ toolName: 'subagent', callId: 'c_exec_1', result: { kind: 'activation', name: 'exec_1' }, parentSessionId: 'p1' });
  org.handleOrgManage('bind_assignment', { assignmentId: prep.assignmentId, receiptRef: rcptExec.receiptRef });

  const d183 = org.handleOrgManage('record_deliverable', { assignmentId: prep.assignmentId, goalVersion: 1, summary: 'total=183' });
  const d143 = org.handleOrgManage('record_deliverable', { assignmentId: prep.assignmentId, goalVersion: 1, summary: 'total=143' });
  assert.equal(d183.ok, true);
  assert.equal(d143.ok, true);
  assert.equal(d183.entry.status, 'pending_review');

  // Missing resultId rejected
  const noId = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    passed: true,
    checkSummary: '尝试无 resultId 验收',
  });
  assert.equal(noId.ok, false);
  assert.equal(noId.code, 'RESULT_ID_REQUIRED');

  // Missing passed rejected (no default true!)
  const noPassed = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    resultId: d183.entry.resultId,
    checkSummary: '省略 passed',
  });
  assert.equal(noPassed.ok, false);
  assert.equal(noPassed.code, 'ACCEPTANCE_REQUIRES_EXPLICIT_PASS');

  // passed: false is rejected and does NOT mark accepted
  const rejected = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    resultId: d143.entry.resultId,
    passed: false,
    verifiedBy: 'reviewer',
    verificationType: 'self_check',
    checkSummary: '143 漏算了重复行 001,40',
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'ACCEPTANCE_REQUIRES_EXPLICIT_PASS');

  // Claiming independent_verification without verifiedBy/verificationRef is rejected
  const fakeIndep = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    resultId: d183.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    checkSummary: '伪造独立核验',
  });
  assert.equal(fakeIndep.ok, false);
  assert.equal(fakeIndep.code, 'MISSING_VERIFICATION_EVIDENCE');

  // Forged unobserved verificationRef is rejected for independent_verification
  const forgedRef = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    resultId: d183.entry.resultId,
    passed: true,
    verifiedBy: 'reviewer',
    verificationType: 'independent_verification',
    verificationRef: 'run_forged_999',
    checkSummary: '伪造不存在的核验引用',
  });
  assert.equal(forgedRef.ok, false);
  assert.equal(forgedRef.code, 'MISSING_VERIFICATION_EVIDENCE');

  // Observe real independent reviewer run on a distinct child session
  org.collaboration.observeSubagentStart({ runId: 'run_reviewer_1', id: 'sess_reviewer', name: 'reviewer' });
  org.collaboration.observeSubagentEnd({
    runId: 'run_reviewer_1',
    id: 'sess_reviewer',
    name: 'reviewer',
    stopReason: 'completed',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ sumAll: 183 }) }],
  });

  // Path A bound verification attestation on d183 (bare runId alone is rejected!)
  const bareReject = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    resultId: d183.entry.resultId,
    passed: true,
    verifiedBy: 'reviewer',
    verificationType: 'independent_verification',
    verificationRef: 'run_reviewer_1',
    checkSummary: '仅传裸 runId 不应通过',
  });
  assert.equal(bareReject.ok, false);
  assert.equal(bareReject.code, 'MISSING_VERIFICATION_EVIDENCE');

  const att183 = org.handleOrgManage('record_verification', {
    assignmentId: prep.assignmentId,
    resultId: d183.entry.resultId,
    verifierRunId: 'run_reviewer_1',
    checks: [{ name: 'sumAll', passed: true, expected: 183, actual: 183 }],
    passed: true,
    summary: '逐行复核 60+83+40=183',
  });
  assert.equal(att183.ok, true);

  // Valid acceptance of ONLY d183 (143 stays pending_review, never batch-approved!)
  const acc183 = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    resultId: d183.entry.resultId,
    passed: true,
    verifiedBy: 'reviewer',
    verificationType: 'independent_verification',
    verificationRef: att183.verificationId,
    checkSummary: '逐行复核 60+83+40=183',
  });
  assert.equal(acc183.ok, true);
  assert.equal(acc183.lifecycleState, 'accepted');
  assert.equal(acc183.resultId, d183.entry.resultId);
  assert.equal(acc183.acceptance.verificationType, 'independent_verification');

  // Duplicate acceptance of same resultId rejected
  const dupAcc = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    resultId: d183.entry.resultId,
    passed: true,
    verifiedBy: 'reviewer',
    verificationType: 'self_check',
    checkSummary: '重复验收',
  });
  assert.equal(dupAcc.ok, false);
  assert.equal(dupAcc.code, 'ALREADY_ACCEPTED');

  // Inspect deliverables: ONLY d183 is accepted, d143 remains draft_only, acceptanceHistory records the accepted entry
  const asgn = org.collaboration.assignments.get(prep.assignmentId);
  assert.equal(asgn.deliverables.filter((d) => d.status === 'accepted').length, 1);
  assert.equal(asgn.deliverables.find((d) => d.resultId === d143.entry.resultId).status, 'pending_review');
  assert.equal(asgn.acceptanceHistory.length, 1);

  // Close plan -> further deliverable recording AND acceptance both rejected with PLAN_CLOSED
  org.handleOrgManage('close_org', { planId: sketch.planId });
  const dAfterClose = org.handleOrgManage('record_deliverable', { assignmentId: prep.assignmentId, goalVersion: 1, summary: 'late' });
  assert.equal(dAfterClose.ok, false);
  assert.equal(dAfterClose.code, 'PLAN_CLOSED');
  const accClosed = org.handleOrgManage('accept_deliverable', {
    assignmentId: prep.assignmentId,
    resultId: d143.entry.resultId,
    passed: true,
    checkSummary: '已关闭方案不应验收',
  });
  assert.equal(accClosed.ok, false);
  assert.equal(accClosed.code, 'PLAN_CLOSED');
});

// =============================================================================
// E1: Machine-verifiable contradiction gate on refuteExperience
// =============================================================================

test('E1: refuteExperience routes version drift to scope_changed, downgrades text-only to challenge, and accepts machine-verified trace contradiction ("苹果香蕉" 2 vs 1)', () => {
  const store = new ExperienceStore();

  // Host records a successful v1 execution
  const t1 = store.recordTrace({
    capabilityId: 'text_split',
    capabilityVersion: '1.0.0',
    ok: true,
    resultSummary: { itemCount: 2 },
  });
  const exp = store.recordExperience({
    taskContext: '中文分词核对',
    capabilityId: 'text_split',
    actionDescription: '调用 text_split 按空格切分',
    observedResultDescription: '有空格输入返回 2 项',
    interpretationDescription: '按空格切分中文词项返回 2 项',
    traceIds: [t1.trace_id],
  });
  assert.equal(exp.ok, true);
  assert.equal(exp.status, 'unverified_hypothesis');

  // 1. Cross-version execution (v2.0.0) -> scope_changed (stale), NOT refuted!
  const tV2 = store.recordTrace({
    capabilityId: 'text_split',
    capabilityVersion: '2.0.0',
    ok: false,
    errorCode: 'SCHEMA_CHANGED',
  });
  const v2Res = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: tV2.trace_id,
    conflictBasis: 'v2 改了参数结构',
  });
  assert.equal(v2Res.ok, true);
  assert.equal(v2Res.refuted, false);
  assert.equal(v2Res.downgradedTo, 'scope_changed');
  assert.equal(v2Res.applicabilityFlags.stale, true);
  assert.notEqual(v2Res.status, 'refuted');

  // Fresh v1 experience WITH registered claimSpec for same-version tests
  const exp2 = store.recordExperience({
    taskContext: '连续中文词串切分',
    capabilityId: 'text_split',
    actionDescription: '调用 text_split 切分连续词串',
    observedResultDescription: '此前含空格样例返回 2 项',
    interpretationDescription: '对连续无空格中文串也可切分为 2 项',
    claimSpec: { field: 'itemCount', operator: 'eq', expected: 2 },
    traceIds: [t1.trace_id],
  });

  // 2. Same-version ok:true trace with ONLY prose conflictBasis (no machine-verifiable contradiction) -> challenge!
  const tSameOk = store.recordTrace({
    capabilityId: 'text_split',
    capabilityVersion: '1.0.0',
    ok: true,
    resultSummary: { itemCount: 2 },
  });
  const proseOnly = store.refuteExperience({
    id: exp2.id,
    counterexampleTraceId: tSameOk.trace_id,
    conflictBasis: '我口头觉得这条经验不对',
  });
  assert.equal(proseOnly.ok, true);
  assert.equal(proseOnly.refuted, false);
  assert.equal(proseOnly.downgradedTo, 'challenge');
  assert.equal(proseOnly.status, 'unverified_hypothesis');
  assert.notEqual(proseOnly.status, 'refuted');

  // 3. Caller-fabricated contradictory boolean without trace evidence -> still challenge!
  const fakeFlag = store.refuteExperience({
    id: exp2.id,
    counterexampleTraceId: tSameOk.trace_id,
    conflictBasis: '假装矛盾',
    independentCheck: { passed: false },
  });
  assert.equal(fakeFlag.ok, true);
  assert.equal(fakeFlag.refuted, false);
  assert.equal(fakeFlag.downgradedTo, 'challenge');
  assert.notEqual(fakeFlag.status, 'refuted');

  // 4. Positive machine-verified contradiction: "苹果香蕉" (no space) -> host trace records itemCount=1, expectation expects itemCount=2!
  const tAppleBanana = store.recordTrace({
    capabilityId: 'text_split',
    capabilityVersion: '1.0.0',
    ok: true,
    resultSummary: { itemCount: 1 },
  });
  const realRefute = store.refuteExperience({
    id: exp2.id,
    counterexampleTraceId: tAppleBanana.trace_id,
    conflictBasis: '输入连续中文词串未切分，期望 2 项但宿主实测仅返回 1 项',
    independentCheck: { field: 'itemCount', operator: 'eq', expected: 2 },
  });
  assert.equal(realRefute.ok, true);
  assert.equal(realRefute.refuted, true);
  assert.equal(realRefute.status, 'refuted');
});

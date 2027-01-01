import test from 'node:test';
import assert from 'node:assert/strict';
import { DshCollaborationBridge } from '../../src/dsh-collaboration.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import { ReviewSessionManager } from '../../src/review-session.js';

function createGroupedPlan(planMgr, objective = 'Sum all rows', acceptance = ['All rows reconciled']) {
  const created = planMgr.sketchPlan({
    schemaVersion: 2,
    goal: { objective, constraints: ['Keep leading zeros'], acceptance },
    roles: [
      { id: 'exec_a', duty: 'compute A' },
      { id: 'exec_b', duty: 'compute B' },
    ],
    relations: [
      { relationId: 'rel_1', from: 'exec_a', to: 'exec_b', kind: 'reviews' },
    ],
    tasks: [
      { id: 't_a', owner: 'exec_a', output: 'sumAll' },
      { id: 't_b', owner: 'exec_b', output: 'sumAll' },
    ],
  });
  assert.equal(created.ok, true);
  planMgr.activatePlan({ planId: created.planId });
  return planMgr.getPlan(created.planId);
}

test('RC4-S1: post-hoc recompute 183 exposes computedFacts & postHocAnalysis without auto-certifying taskAcceptance', () => {
  const planMgr = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'p-rc4-1' });
  const planRec = createGroupedPlan(planMgr);
  const csv = '001,60\n002,83\n001,40';

  // No pre-bound outputContract on prepareAssignment
  const prepA = collab.prepareAssignment({ plan: planRec.plan, taskId: 't_a' });
  const prepB = collab.prepareAssignment({ plan: planRec.plan, taskId: 't_b' });

  const rA = collab.observeToolResult({ toolName: 'subagent', callId: 'cA', args: { name: 'wa', prompt: `TASK:A\n<material>\n${csv}\n</material>` }, result: { name: 'wa', id: 'sA' } });
  const rB = collab.observeToolResult({ toolName: 'subagent', callId: 'cB', args: { name: 'wb', prompt: `TASK:B\n<material>\n${csv}\n</material>` }, result: { name: 'wb', id: 'sB' } });
  collab.observeSubagentStart({ runId: 'runA', id: 'sA', name: 'wa', parentSessionId: 'p-rc4-1' });
  collab.observeSubagentEnd({ runId: 'runA', id: 'sA', name: 'wa', parentSessionId: 'p-rc4-1', observedOutput: JSON.stringify({ byId: { '001': 100, '002': 83 } }) });
  collab.observeSubagentStart({ runId: 'runB', id: 'sB', name: 'wb', parentSessionId: 'p-rc4-1' });
  collab.observeSubagentEnd({ runId: 'runB', id: 'sB', name: 'wb', parentSessionId: 'p-rc4-1', observedOutput: JSON.stringify({ byId: { '001': 100, '002': 83 } }) });

  collab.bindAssignment({ assignmentId: prepA.assignmentId, receiptRef: rA.receiptRef });
  collab.bindAssignment({ assignmentId: prepB.assignmentId, receiptRef: rB.receiptRef });

  const totals = { sumAll: { sourcePath: 'byId', op: 'sum_values' }, dup001: { sourcePath: 'byId.001' } };
  const dA = collab.recordResultDelivery({ assignmentId: prepA.assignmentId, goalVersion: 1, inputRef: 'csv1', inputMaterial: csv, structuredOutput: { sumAll: 183, dup001: 100 }, projections: totals, summary: '183' });
  const dB = collab.recordResultDelivery({ assignmentId: prepB.assignmentId, goalVersion: 1, inputRef: 'csv1', inputMaterial: csv, structuredOutput: { sumAll: 183, dup001: 100 }, projections: totals, summary: '183' });

  const cmp = collab.compareDeliverables({
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dA.entry.resultId,
    peerAssignmentId: prepB.assignmentId,
    peerResultId: dB.entry.resultId,
    fields: ['sumAll', 'dup001'],
    plan: planRec.plan,
  });
  assert.equal(cmp.ok, true);
  assert.equal(cmp.reportedValuesEqual, true);
  assert.equal(cmp.computedFacts.reportedValuesEqual, true);
  assert.equal(cmp.postHocAnalysis.usedPostHocProjection, true);
  assert.equal(cmp.postHocAnalysis.recomputedValuesMatch, true);
  assert.equal(cmp.taskAcceptance.eligible, false);
  assert.equal(cmp.passed, false);

  // Independent verification cannot auto-accept post-hoc-only comparison
  const badAccept = collab.acceptDeliverable({
    assignmentId: prepA.assignmentId,
    resultId: dA.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    verificationRef: cmp.verificationId,
    checkSummary: 'Trying independent acceptance on post-hoc projection',
    plan: planRec.plan,
  });
  assert.equal(badAccept.ok, false);

  // Explicit voluntary adoption as self_check still works
  const adopted = collab.acceptDeliverable({
    assignmentId: prepA.assignmentId,
    resultId: dA.entry.resultId,
    passed: true,
    verificationType: 'self_check',
    checkSummary: 'User/model explicitly adopted post-hoc sum_values=183',
    plan: planRec.plan,
  });
  assert.equal(adopted.ok, true);

  // Shared validity query in org_status reflects the exact same non-independent validity
  const status = collab.getStatusForPlan(planRec);
  const asgnStatus = status.assignments.find((x) => x.assignmentId === prepA.assignmentId);
  assert.equal(asgnStatus.accepted, true);
  assert.equal(asgnStatus.verificationValidity.valid, false);
  assert.equal(asgnStatus.verificationValidity.taskAcceptance.eligible, false);
});

test('RC4-S2: explicit run-bound inputMaterial works with multi-line prompts and authorized partial scope does not extrapolate to full', () => {
  const planMgr = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'p-rc4-2' });
  const planRec = createGroupedPlan(planMgr);
  const tsv = '001\t60\n002\t83\n001\t40';

  // Full run-bound material succeeds even when prompt has multiple instruction lines before it
  const prepA = collab.prepareAssignment({ plan: planRec.plan, taskId: 't_a', inputMaterial: { content: tsv, scope: 'full' } });
  const prepB = collab.prepareAssignment({ plan: planRec.plan, taskId: 't_b', inputMaterial: { content: tsv, scope: 'full' } });
  const rA = collab.observeToolResult({ toolName: 'subagent', callId: 'mA', args: { name: 'wa', prompt: `Line 1 instr\nLine 2 instr\n${tsv}` }, result: { name: 'wa', id: 'sA' } });
  const rB = collab.observeToolResult({ toolName: 'subagent', callId: 'mB', args: { name: 'wb', prompt: `Line 1 instr\nLine 2 instr\n${tsv}` }, result: { name: 'wb', id: 'sB' } });
  collab.observeSubagentStart({ runId: 'runA', id: 'sA', name: 'wa', parentSessionId: 'p-rc4-2' });
  collab.observeSubagentEnd({ runId: 'runA', id: 'sA', name: 'wa', parentSessionId: 'p-rc4-2', observedOutput: JSON.stringify({ sumAll: 183 }) });
  collab.observeSubagentStart({ runId: 'runB', id: 'sB', name: 'wb', parentSessionId: 'p-rc4-2' });
  collab.observeSubagentEnd({ runId: 'runB', id: 'sB', name: 'wb', parentSessionId: 'p-rc4-2', observedOutput: JSON.stringify({ sumAll: 183 }) });
  collab.bindAssignment({ assignmentId: prepA.assignmentId, receiptRef: rA.receiptRef });
  collab.bindAssignment({ assignmentId: prepB.assignmentId, receiptRef: rB.receiptRef });

  const dA = collab.recordResultDelivery({ assignmentId: prepA.assignmentId, goalVersion: 1, inputRef: 'tsv1', inputMaterial: tsv, structuredOutput: { sumAll: 183 }, summary: '183' });
  const dB = collab.recordResultDelivery({ assignmentId: prepB.assignmentId, goalVersion: 1, inputRef: 'tsv1', inputMaterial: tsv, structuredOutput: { sumAll: 183 }, summary: '183' });
  const cmpFull = collab.compareDeliverables({ primaryAssignmentId: prepA.assignmentId, primaryResultId: dA.entry.resultId, peerAssignmentId: prepB.assignmentId, peerResultId: dB.entry.resultId, fields: ['sumAll'], plan: planRec.plan });
  assert.equal(cmpFull.passed, true);
  assert.equal(cmpFull.inputIdentity, 'same');

  // Authorized partial scope reports partial_same and does NOT extrapolate to full-dataset 'same'
  const prepP1 = collab.prepareAssignment({ plan: planRec.plan, taskId: 't_a', inputMaterial: { content: '001\t40', scope: 'partial' } });
  const prepP2 = collab.prepareAssignment({ plan: planRec.plan, taskId: 't_b', inputMaterial: { content: '001\t40', scope: 'partial' } });
  const rP1 = collab.observeToolResult({ toolName: 'subagent', callId: 'p1', args: { name: 'wp1', prompt: `Slice\n001\t40` }, result: { name: 'wp1', id: 'sP1' } });
  const rP2 = collab.observeToolResult({ toolName: 'subagent', callId: 'p2', args: { name: 'wp2', prompt: `Slice\n001\t40` }, result: { name: 'wp2', id: 'sP2' } });
  collab.observeSubagentStart({ runId: 'runP1', id: 'sP1', name: 'wp1', parentSessionId: 'p-rc4-2' });
  collab.observeSubagentEnd({ runId: 'runP1', id: 'sP1', name: 'wp1', parentSessionId: 'p-rc4-2', observedOutput: JSON.stringify({ part: 40 }) });
  collab.observeSubagentStart({ runId: 'runP2', id: 'sP2', name: 'wp2', parentSessionId: 'p-rc4-2' });
  collab.observeSubagentEnd({ runId: 'runP2', id: 'sP2', name: 'wp2', parentSessionId: 'p-rc4-2', observedOutput: JSON.stringify({ part: 40 }) });
  collab.bindAssignment({ assignmentId: prepP1.assignmentId, receiptRef: rP1.receiptRef });
  collab.bindAssignment({ assignmentId: prepP2.assignmentId, receiptRef: rP2.receiptRef });
  const dP1 = collab.recordResultDelivery({ assignmentId: prepP1.assignmentId, goalVersion: 1, inputRef: 'slice1', inputMaterial: '001\t40', structuredOutput: { part: 40 }, summary: '40' });
  const dP2 = collab.recordResultDelivery({ assignmentId: prepP2.assignmentId, goalVersion: 1, inputRef: 'slice1', inputMaterial: '001\t40', structuredOutput: { part: 40 }, summary: '40' });
  const cmpPart = collab.compareDeliverables({ primaryAssignmentId: prepP1.assignmentId, primaryResultId: dP1.entry.resultId, peerAssignmentId: prepP2.assignmentId, peerResultId: dP2.entry.resultId, fields: ['part'], plan: planRec.plan });
  assert.equal(cmpPart.inputIdentity, 'partial_same');
  assert.equal(cmpPart.reportedValuesEqual, true);
  assert.equal(cmpPart.passed, false);
});

test('RC4-S3: separates objective-only, same-objective-different-criteria, and exact-criteria delivery', () => {
  const planMgr = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'p-rc4-3' });
  const reviewMgr = new ReviewSessionManager({ planManager: planMgr, collaboration: collab });
  collab.attachReviewSession(reviewMgr);

  const planA = createGroupedPlan(planMgr, 'Check all rows', ['RULE_ALPHA_99']);
  const planB = createGroupedPlan(planMgr, 'Check all rows', ['RULE_BETA_77']);

  const revB = reviewMgr.prepareReview({ target: { kind: 'plan', planId: planB.plan.planId }, scope: ['RULE_BETA_77'] });
  assert.equal(revB.ok, true);

  // Control 1: Objective-only delivery -> hostDeliveredFields=['objective'], targetVersionDelivered=false
  collab.observeToolResult({ toolName: 'subagent', callId: 'obj1', args: { name: 'rev-obj', prompt: `review=${revB.reviewId}\nCheck all rows` }, result: { name: 'rev-obj', id: 's-obj' } });
  const objCheck = collab.inspectTargetDeliveryToSession({
    sessionId: 's-obj',
    reviewId: revB.reviewId,
    targetKind: 'plan',
    targetPlanObjective: 'Check all rows',
    targetPlanAcceptance: ['RULE_BETA_77'],
    reviewScope: ['RULE_BETA_77'],
  });
  assert.equal(objCheck.invited, true);
  assert.equal(objCheck.targetVersionDelivered, false);
  assert.deepEqual(objCheck.deliveredFields, ['objective']);
  assert.deepEqual(objCheck.deliveredScopes, ['objective']);
  assert.equal(objCheck.reason, 'objective_only_without_target_criteria');

  // Control 2: Same objective + Plan A's criteria (RULE_ALPHA_99) does NOT satisfy Plan B's review (RULE_BETA_77)
  collab.observeToolResult({ toolName: 'subagent', callId: 'wrongCrit', args: { name: 'rev-wrong', prompt: `review=${revB.reviewId}\nCheck all rows\nAcceptance: RULE_ALPHA_99` }, result: { name: 'rev-wrong', id: 's-wrong' } });
  const wrongCritCheck = collab.inspectTargetDeliveryToSession({
    sessionId: 's-wrong',
    reviewId: revB.reviewId,
    targetKind: 'plan',
    targetPlanObjective: 'Check all rows',
    targetPlanAcceptance: ['RULE_BETA_77'],
    reviewScope: ['RULE_BETA_77'],
  });
  assert.equal(wrongCritCheck.targetVersionDelivered, false);
  assert.ok(!wrongCritCheck.deliveredScopes.includes('RULE_BETA_77'));

  // Control 3: Exact criteria delivered (RULE_BETA_77) -> targetVersionDelivered=true & targetVersionReviewed.established=true
  collab.observeToolResult({ toolName: 'subagent', callId: 'exactCrit', args: { name: 'rev-exact', prompt: `review=${revB.reviewId}\nCheck all rows\nAcceptance: RULE_BETA_77` }, result: { name: 'rev-exact', id: 's-exact' } });
  collab.observeSubagentStart({ runId: 'run-exact', id: 's-exact', name: 'rev-exact', parentSessionId: 'p-rc4-3' });
  collab.observeSubagentEnd({
    runId: 'run-exact',
    id: 's-exact',
    name: 'rev-exact',
    parentSessionId: 'p-rc4-3',
    lastAssistantMessage: JSON.stringify({ reviewId: revB.reviewId, stance: 'agree', checkedScope: ['RULE_BETA_77'], summary: 'Verified RULE_BETA_77' }),
  });
  const revStatus = reviewMgr.reviewStatus({ reviewId: revB.reviewId });
  assert.equal(revStatus.evidenceTiers.targetVersionReviewed.established, true);
  assert.equal(revStatus.evidenceTiers.targetVersionReviewed.targetVersionDelivered, true);
  assert.ok(revStatus.evidenceTiers.targetVersionReviewed.hostDeliveredScopes.includes('RULE_BETA_77'));
  assert.ok(revStatus.evidenceTiers.targetVersionReviewed.machineVerifiedScope.includes('RULE_BETA_77'));
});

test('A1: a mistaken direct total cannot be confirmed by selecting a peer subtotal after the run', () => {
  const { plan } = createGroupedPlan(new OrganizationPlanManager());
  const c = new DshCollaborationBridge({ parentSessionId: 'audit-one' });
  const input = 'one,12\ntwo,30';
  function submit(id, output, projections) {
    const { assignmentId } = c.prepareAssignment({ plan, taskId: 't_' + id, inputMaterial: input });
    const { receiptRef } = c.observeToolResult({
      toolName: 'subagent', callId: id, args: { name: id, prompt: input }, result: { name: id, id },
    });
    const run = { runId: 'run-' + id, id, name: id, parentSessionId: 'audit-one' };
    c.observeSubagentStart(run);
    c.observeSubagentEnd({ ...run, observedOutput: JSON.stringify(output) });
    c.bindAssignment({ assignmentId, receiptRef });
    const d = c.recordResultDelivery({
      assignmentId, goalVersion: 1, inputRef: 'rows', inputMaterial: input,
      structuredOutput: { total: 12 }, projections, summary: 'total=12',
    });
    assert.ok(d.ok);
    return { assignmentId, resultId: d.entry.resultId };
  }
  const a = submit('a', { total: 12 });
  const b = submit('b', { amounts: { one: 12, two: 30 } }, { total: { sourcePath: 'amounts.one' } });
  const result = c.compareDeliverables({
    primaryAssignmentId: a.assignmentId, primaryResultId: a.resultId,
    peerAssignmentId: b.assignmentId, peerResultId: b.resultId, fields: ['total'], plan,
  });
  assert.equal(result.inputIdentity, 'same');
  assert.equal(result.reportedValuesEqual, true);
  assert.equal(result.postHocAnalysis.usedPostHocProjection, true);
  assert.equal(result.taskAcceptance.eligible, false);
  assert.equal(result.passed, false);
});

test('B1: late material binding cannot establish that a shared line is the complete input', () => {
  const { plan } = createGroupedPlan(new OrganizationPlanManager());
  const c = new DshCollaborationBridge({ parentSessionId: 'audit-two' });
  const fragment = 'two,30';
  const receipt = c.observeToolResult({
    toolName: 'subagent', callId: 'dispatch', args: { name: 'a', prompt: 'one,12\n' + fragment },
    result: { name: 'a', id: 'worker' },
  });
  const run = { runId: 'run-a', id: 'worker', name: 'a', parentSessionId: 'audit-two' };
  c.observeSubagentStart(run);
  c.observeSubagentEnd({ ...run, observedOutput: JSON.stringify({ total: 42 }) });
  const { assignmentId } = c.prepareAssignment({ plan, taskId: 't_a', inputMaterial: fragment });
  c.bindAssignment({ assignmentId, receiptRef: receipt.receiptRef });
  const d = c.recordResultDelivery({
    assignmentId, goalVersion: 1, inputRef: 'rows', inputMaterial: fragment,
    structuredOutput: { total: 42 }, summary: 'total=42',
  });
  assert.ok(d.ok);
  assert.equal(d.entry.inputDeliveredVerified, 'partial');
});

test('C1: delivery of one acceptance criterion cannot validate another self-reported criterion', () => {
  const plans = new OrganizationPlanManager();
  const c = new DshCollaborationBridge({ parentSessionId: 'audit-three' });
  const reviews = new ReviewSessionManager({ planManager: plans, collaboration: c });
  c.attachReviewSession(reviews);
  const { plan } = createGroupedPlan(plans, 'Check totals', ['rule_one', 'rule_two']);
  const { reviewId } = reviews.prepareReview({
    target: { kind: 'plan', planId: plan.planId }, scope: ['rule_one', 'rule_two'],
  });
  c.observeToolResult({
    toolName: 'subagent', callId: 'dispatch', args: { name: 'a', prompt: 'review=' + reviewId + '\nCheck totals\nrule_one' },
    result: { name: 'a', id: 'worker' },
  });
  const run = { runId: 'run-c', id: 'worker', name: 'a', parentSessionId: 'audit-three' };
  c.observeSubagentStart(run);
  c.observeSubagentEnd({
    ...run, lastAssistantMessage: JSON.stringify({ reviewId, checkedScope: ['rule_two'], summary: 'checked' }),
  });
  const tier = reviews.reviewStatus({ reviewId }).evidenceTiers.targetVersionReviewed;
  assert.ok(tier.hostDeliveredScopes.includes('rule_one'));
  assert.deepEqual(tier.selfReportedScopes, ['rule_two']);
  assert.equal(tier.established, false);
  assert.deepEqual(tier.machineVerifiedScope, []);
});

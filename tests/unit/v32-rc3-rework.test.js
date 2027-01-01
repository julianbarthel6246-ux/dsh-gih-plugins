import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DshCollaborationBridge, computeMaterialHash } from '../../src/dsh-collaboration.js';
import { ReviewSessionManager } from '../../src/review-session.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import { ExperienceStore, validateApplicabilityDomain } from '../../src/experience-store.js';

function setupTwoWorkerPlan(collab, planMgr, { outputContractA = null, outputContractB = null } = {}) {
  const sketched = planMgr.sketchPlan({
    schemaVersion: 2,
    goal: { objective: 'Compute grand total across all rows', constraints: [], acceptance: ['sumAll'] },
    roles: [
      { id: 'worker_a', duty: 'compute grouped or total' },
      { id: 'worker_b', duty: 'independent check' },
    ],
    tasks: [
      { id: 't_a', owner: 'worker_a', output: 'sumAll' },
      { id: 't_b', owner: 'worker_b', output: 'sumAll' },
    ],
  });
  assert.equal(sketched.ok, true);
  planMgr.activatePlan({ planId: sketched.planId });
  const plan = planMgr.getPlan(sketched.planId).plan;
  const prepA = collab.prepareAssignment({ plan, taskId: 't_a', outputContract: outputContractA });
  const prepB = collab.prepareAssignment({ plan, taskId: 't_b', outputContract: outputContractB });
  return { plan, planId: sketched.planId, prepA, prepB };
}

test('R1 control: both sides have only grouped byId tables — pre-bound sum_values contract blocks post-hoc first-group pick', () => {
  const planMgr = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'parent-r1' });
  const sumContract = { sumAll: { sourcePath: 'byId', op: 'sum_values' } };
  const { plan, prepA, prepB } = setupTwoWorkerPlan(collab, planMgr, {
    outputContractA: sumContract,
    outputContractB: sumContract,
  });

  const csv = '001,60\n002,83\n001,40';
  const rA = collab.observeToolResult({ toolName: 'subagent', callId: 'cA', args: { name: 'a', prompt: `TASK:A\n<material>\n${csv}\n</material>` }, result: { name: 'a', id: 'sess-a' } });
  const rB = collab.observeToolResult({ toolName: 'subagent', callId: 'cB', args: { name: 'b', prompt: `TASK:B\n<material>\n${csv}\n</material>` }, result: { name: 'b', id: 'sess-b' } });
  collab.observeSubagentStart({ runId: 'run-a', id: 'sess-a', name: 'a', parentSessionId: 'parent-r1' });
  collab.observeSubagentEnd({ runId: 'run-a', id: 'sess-a', name: 'a', parentSessionId: 'parent-r1', lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ byId: { '001': 100, '002': 83 } }) }] });
  collab.observeSubagentStart({ runId: 'run-b', id: 'sess-b', name: 'b', parentSessionId: 'parent-r1' });
  collab.observeSubagentEnd({ runId: 'run-b', id: 'sess-b', name: 'b', parentSessionId: 'parent-r1', lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ byId: { '001': 100, '002': 83 } }) }] });

  collab.bindAssignment({ assignmentId: prepA.assignmentId, receiptRef: rA.receiptRef });
  collab.bindAssignment({ assignmentId: prepB.assignmentId, receiptRef: rB.receiptRef });

  // Both sides try post-hoc picking first group byId.001 (100) instead of pre-bound sum_values (183)
  const dA = collab.recordResultDelivery({
    assignmentId: prepA.assignmentId,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    projections: { sumAll: { sourcePath: 'byId.001' } },
    structuredOutput: { sumAll: 100 },
    summary: 'sumAll=100',
  });
  const dB = collab.recordResultDelivery({
    assignmentId: prepB.assignmentId,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    projections: { sumAll: { sourcePath: 'byId.001' } },
    structuredOutput: { sumAll: 100 },
    summary: 'sumAll=100',
  });
  const cmpBad = collab.compareDeliverables({
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dA.entry.resultId,
    peerAssignmentId: prepB.assignmentId,
    peerResultId: dB.entry.resultId,
    fields: ['sumAll'],
    plan,
  });
  assert.equal(cmpBad.ok, true);
  assert.equal(cmpBad.reportedValuesEqual, true);
  assert.equal(cmpBad.passed, false);

  // Genuine sum_values=183 matching pre-bound contract PASSES
  const dAOk = collab.recordResultDelivery({
    assignmentId: prepA.assignmentId,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    projections: { sumAll: { sourcePath: 'byId', op: 'sum_values' } },
    structuredOutput: { sumAll: 183 },
    summary: 'sumAll=183',
  });
  const dBOk = collab.recordResultDelivery({
    assignmentId: prepB.assignmentId,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    projections: { sumAll: { sourcePath: 'byId', op: 'sum_values' } },
    structuredOutput: { sumAll: 183 },
    summary: 'sumAll=183',
  });
  const cmpGood = collab.compareDeliverables({
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dAOk.entry.resultId,
    peerAssignmentId: prepB.assignmentId,
    peerResultId: dBOk.entry.resultId,
    fields: ['sumAll'],
    plan,
  });
  assert.equal(cmpGood.ok, true);
  assert.equal(cmpGood.passed, true);
  assert.equal(cmpGood.inputIdentity, 'same');
});

test('R2-R5 controls: empty material rejected, deterministic sort_rows transform verified, unverified free-text transform stays different', () => {
  assert.equal(computeMaterialHash('').empty, true);
  assert.equal(computeMaterialHash('   ').empty, true);
  assert.equal(computeMaterialHash({ contentHash: 'abc' }).hashOnly, true);

  const planMgr = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'parent-r4' });
  const { plan, prepA, prepB } = setupTwoWorkerPlan(collab, planMgr);

  const csvA = '001,60\n002,83\n001,40';
  const csvReordered = '001,40\n001,60\n002,83';
  const hashA = createHash('sha256').update(csvA, 'utf8').digest('hex');

  const rA = collab.observeToolResult({ toolName: 'subagent', callId: 'cA', args: { name: 'a', prompt: `MODE:A\n<material>\n${csvA}\n</material>` }, result: { name: 'a', id: 'sess-a' } });
  const rB = collab.observeToolResult({ toolName: 'subagent', callId: 'cB', args: { name: 'b', prompt: `MODE:B\n<material>\n${csvReordered}\n</material>` }, result: { name: 'b', id: 'sess-b' } });
  collab.observeSubagentStart({ runId: 'run-a', id: 'sess-a', name: 'a', parentSessionId: 'parent-r4' });
  collab.observeSubagentEnd({ runId: 'run-a', id: 'sess-a', name: 'a', parentSessionId: 'parent-r4', lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ sumAll: 183 }) }] });
  collab.observeSubagentStart({ runId: 'run-b', id: 'sess-b', name: 'b', parentSessionId: 'parent-r4' });
  collab.observeSubagentEnd({ runId: 'run-b', id: 'sess-b', name: 'b', parentSessionId: 'parent-r4', lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ sumAll: 183 }) }] });
  collab.bindAssignment({ assignmentId: prepA.assignmentId, receiptRef: rA.receiptRef });
  collab.bindAssignment({ assignmentId: prepB.assignmentId, receiptRef: rB.receiptRef });

  // Verified deterministic sort_rows transform passes
  const dA = collab.recordResultDelivery({ assignmentId: prepA.assignmentId, goalVersion: 1, inputRef: 'orders', inputMaterial: csvA, structuredOutput: { sumAll: 183 }, summary: '183' });
  const dBVerified = collab.recordResultDelivery({
    assignmentId: prepB.assignmentId,
    goalVersion: 1,
    inputRef: 'orders',
    inputMaterial: csvReordered,
    inputTransform: { fromHash: hashA, basis: 'row order normalized', op: 'sort_rows' },
    structuredOutput: { sumAll: 183 },
    summary: '183',
  });
  const cmpOk = collab.compareDeliverables({
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dA.entry.resultId,
    peerAssignmentId: prepB.assignmentId,
    peerResultId: dBVerified.entry.resultId,
    fields: ['sumAll'],
    plan,
  });
  assert.equal(cmpOk.inputIdentity, 'same');
  assert.equal(cmpOk.inputIdentityReason, 'verified_equivalence_transform');
  assert.equal(cmpOk.passed, true);

  // Free-text transform without verifiable op stays different + records equivalenceClaim.verified=false
  const dBUnverified = collab.recordResultDelivery({
    assignmentId: prepB.assignmentId,
    goalVersion: 1,
    inputRef: 'orders',
    inputMaterial: csvReordered,
    inputTransform: { fromHash: hashA, basis: 'trust me same rows' },
    structuredOutput: { sumAll: 183 },
    summary: '183',
  });
  const cmpNo = collab.compareDeliverables({
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dA.entry.resultId,
    peerAssignmentId: prepB.assignmentId,
    peerResultId: dBUnverified.entry.resultId,
    fields: ['sumAll'],
    plan,
  });
  assert.equal(cmpNo.inputIdentity, 'different');
  assert.equal(cmpNo.inputIdentityReason, 'unverified_equivalence_claim');
  assert.equal(cmpNo.equivalenceClaim?.verified, false);
  assert.equal(cmpNo.reportedValuesEqual, true);
  assert.equal(cmpNo.passed, false);
});

test('R6 control: validateApplicabilityDomain rejects unknown keys & mixed forms while allowing valid multi-predicate refutation', () => {
  const bad = validateApplicabilityDomain({ minLength: 1, mustContainSeparator: true });
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.unknownKeys, ['mustContainSeparator']);

  const store = new ExperienceStore();
  const t1 = store.recordTrace({ capabilityId: 'gih_tokenize', version: '1.0.0', args: { input: { text: 'a b c' } }, ok: true, resultSummary: { words_length: 3 } });
  const exp = store.recordExperience({
    taskContext: 'multi-word text',
    capabilityId: 'gih_tokenize',
    actionDescription: 'tokenize', observedResultDescription: '3 words', interpretationDescription: 'contains space and length >= 3 yields >= 2 words',
    traceIds: [t1.trace_id],
    claimSpec: {
      field: 'words_length',
      operator: 'gte',
      expected: 2,
      scopeKind: 'class',
      applicabilityDomain: { minLength: 3, textContains: ' ' },
    },
  });
  assert.equal(exp.ok, true);
  // In-domain counterexample refutes cleanly
  const t2 = store.recordTrace({ capabilityId: 'gih_tokenize', version: '1.0.0', args: { input: { text: 'x y' } }, ok: true, resultSummary: { words_length: 1 } });
  const ref = store.refuteExperience({ id: exp.id, counterexampleTraceId: t2.trace_id, conflictBasis: 'in-domain contradiction' });
  assert.equal(ref.status, 'refuted');
});

test('R7 control: same review with two dissents — explicit replyTo msg-1 marks msg-1 replied and leaves msg-2 unreplied', () => {
  const collab = new DshCollaborationBridge({ parentSessionId: 'parent-r7' });
  collab.observePeerMessageEvent({
    parentSessionId: 'parent-r7',
    senderSessionId: 'sess-b',
    recipientSessionId: 'sess-a',
    sourceKind: 'agent-message',
    messageId: 'msg-1',
    reviewId: 'rev-1',
    sendSucceeded: true,
    recipientObserved: true,
  });
  collab.observePeerMessageEvent({
    parentSessionId: 'parent-r7',
    senderSessionId: 'sess-c',
    recipientSessionId: 'sess-a',
    sourceKind: 'agent-message',
    messageId: 'msg-2',
    reviewId: 'rev-1',
    sendSucceeded: true,
    recipientObserved: true,
  });
  collab.observeSubagentStart({ runId: 'run-a-reply', id: 'sess-a', name: 'worker-a', parentSessionId: 'parent-r7' });
  collab.observeSubagentEnd({
    runId: 'run-a-reply',
    id: 'sess-a',
    name: 'worker-a',
    parentSessionId: 'parent-r7',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ reviewId: 'rev-1', replyTo: 'msg-1', stance: 'comment', summary: 'Replying only to msg-1' }) }],
  });

  const p1 = collab.getPeerDeliveryProof({ messageId: 'msg-1' });
  const p2 = collab.getPeerDeliveryProof({ messageId: 'msg-2' });
  assert.equal(p1.recipientReplied, true);
  assert.equal(p1.recipientReplyStatus, 'replied');
  assert.equal(p2.recipientReplied, false);
  assert.equal(p2.recipientReplyStatus, 'replied_to_other_message');
});

test('R8 controls: ID-only vs exact version vs stale version vs partial content', () => {
  const planMgr = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'parent-r8' });
  const rs = new ReviewSessionManager({ planManager: planMgr, collaboration: collab });
  collab.attachReviewSession(rs);

  const sk = planMgr.sketchPlan({
    schemaVersion: 2,
    goal: { objective: 'Apply policy ALPHA-99 to all rows', constraints: [], acceptance: ['ALPHA-99'] },
    roles: [{ id: 'a', duty: 'check' }],
    tasks: [{ id: 't1', owner: 'a', output: 'total' }],
  });
  planMgr.activatePlan({ planId: sk.planId });
  const prep = rs.prepareReview({ target: { kind: 'plan', planId: sk.planId }, scope: ['ALPHA-99'] });
  const revId = prep.reviewId;

  // 1. ID-only session -> invited=true, targetVersionDelivered=false
  collab.observeToolResult({ toolName: 'subagent', callId: 'c1', args: { name: 'r-id-only', prompt: `review=${revId}\n001,60` }, result: { name: 'r-id-only', id: 's-id-only' } });
  const infoIdOnly = collab.inspectTargetDeliveryToSession({ sessionId: 's-id-only', reviewId: revId, targetKind: 'plan', targetPlanObjective: 'Apply policy ALPHA-99 to all rows' });
  assert.equal(infoIdOnly.invited, true);
  assert.equal(infoIdOnly.targetVersionDelivered, false);

  // 2. Old/stale version session -> targetVersionDelivered=false
  collab.observeToolResult({ toolName: 'subagent', callId: 'c2', args: { name: 'r-stale', prompt: `review=${revId}\nApply policy ALPHA-01 (old)` }, result: { name: 'r-stale', id: 's-stale' } });
  const infoStale = collab.inspectTargetDeliveryToSession({ sessionId: 's-stale', reviewId: revId, targetKind: 'plan', targetPlanObjective: 'Apply policy ALPHA-99 to all rows' });
  assert.equal(infoStale.invited, true);
  assert.equal(infoStale.targetVersionDelivered, false);

  // 3. Partial snippet session (only partial phrase, not full objective/hash) -> targetVersionDelivered=false
  collab.observeToolResult({ toolName: 'subagent', callId: 'c3', args: { name: 'r-partial', prompt: `review=${revId}\nApply policy` }, result: { name: 'r-partial', id: 's-partial' } });
  const infoPartial = collab.inspectTargetDeliveryToSession({ sessionId: 's-partial', reviewId: revId, targetKind: 'plan', targetPlanObjective: 'Apply policy ALPHA-99 to all rows' });
  assert.equal(infoPartial.invited, true);
  assert.equal(infoPartial.targetVersionDelivered, false);

  // 4. Exact current version delivered -> targetVersionDelivered=true
  collab.observeToolResult({ toolName: 'subagent', callId: 'c4', args: { name: 'r-full', prompt: `review=${revId}\nApply policy ALPHA-99 to all rows` }, result: { name: 'r-full', id: 's-full' } });
  const infoFull = collab.inspectTargetDeliveryToSession({ sessionId: 's-full', reviewId: revId, targetKind: 'plan', targetPlanObjective: 'Apply policy ALPHA-99 to all rows' });
  assert.equal(infoFull.invited, true);
  assert.equal(infoFull.targetVersionDelivered, true);
});

test('Memory hygiene: _dispatchTexts cleared on plan close & dispose; _traceInputFacts purged on forget & eviction', () => {
  const planMgr = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'parent-mem' });
  const { planId, prepA } = setupTwoWorkerPlan(collab, planMgr);
  const rA = collab.observeToolResult({ toolName: 'subagent', callId: 'cMem', args: { name: 'a', prompt: 'SECRET_DISPATCH_TEXT' }, result: { name: 'a', id: 'sess-a' } });
  collab.bindAssignment({ assignmentId: prepA.assignmentId, receiptRef: rA.receiptRef });
  assert.equal(collab._dispatchTexts.has(rA.receiptRef), true);
  const cleared = collab.clearPlanDispatchTexts(planId);
  assert.equal(cleared, 1);
  assert.equal(collab._dispatchTexts.has(rA.receiptRef), false);

  const store = new ExperienceStore({ maxTraces: 2 });
  const t1 = store.recordTrace({ capabilityId: 'c', version: '1', args: { secret: 'CANARY_1' }, ok: true, resultSummary: {} });
  const t2 = store.recordTrace({ capabilityId: 'c', version: '1', args: { secret: 'CANARY_2' }, ok: true, resultSummary: {} });
  assert.equal(store._traceInputFacts.size, 2);
  // Eviction drops t1 input facts
  const t3 = store.recordTrace({ capabilityId: 'c', version: '1', args: { secret: 'CANARY_3' }, ok: true, resultSummary: {} });
  assert.equal(store._traceInputFacts.has(t1.trace_id), false);
  assert.equal(store._traceInputFacts.has(t2.trace_id), true);
  assert.equal(store._traceInputFacts.has(t3.trace_id), true);
  const exp = store.recordExperience({ taskContext: 'x', capabilityId: 'c', actionDescription: 'run', observedResultDescription: 'ok', interpretationDescription: 'y', traceIds: [t3.trace_id] });
  store.forgetExperience({ id: exp.id });
  assert.equal(store._traceInputFacts.has(t3.trace_id), false);
  store.dispose();
  assert.equal(store._traceInputFacts.size, 0);
});

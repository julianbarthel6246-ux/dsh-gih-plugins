import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DshCollaborationBridge,
  extractBoundedReviewPayload,
  computeMaterialHash,
} from '../../src/dsh-collaboration.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import { ReviewSessionManager } from '../../src/review-session.js';
import { ExperienceStore } from '../../src/experience-store.js';

function createCollabFixture({ csvA = '001,60\n002,83\n001,40', csvB = '001,60\n002,83\n001,40', outA, outB, contractB = null } = {}) {
  const pm = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'parent-1' });
  const exp = new ExperienceStore();
  const rs = new ReviewSessionManager({ planManager: pm, collaboration: collab, experienceStore: exp });
  collab.attachReviewSession(rs);

  const sk = pm.sketchPlan({
    schemaVersion: 2,
    goal: { objective: 'Audit order totals', constraints: ['preserve leading zeros'], acceptance: ['sumAll', 'dup001'] },
    roles: [
      { id: 'r_a', duty: 'sum all rows', binding: 'subagent' },
      { id: 'r_b', duty: 'group by id', binding: 'subagent' },
    ],
    relations: [{ relationId: 'rel_1', from: 'r_b', to: 'r_a', kind: 'reviews' }],
    tasks: [
      { id: 't_a', owner: 'r_a', output: 'sumAll & dup001' },
      { id: 't_b', owner: 'r_b', output: 'byId grouped totals' },
    ],
  });
  assert.equal(sk.ok, true);
  assert.equal(pm.activatePlan({ planId: sk.planId }).ok, true);
  const plan = pm.getPlan(sk.planId).plan;

  const prepA = collab.prepareAssignment({ plan, taskId: 't_a' });
  const prepB = collab.prepareAssignment({ plan, taskId: 't_b', outputContract: contractB });

  const rcptA = collab.observeToolResult({
    toolName: 'subagent',
    callId: 'c-a',
    args: { name: 'worker-a', prompt: `MODE:SUM_ALL\n<material>\n${csvA}\n</material>` },
    result: { kind: 'activation', name: 'worker-a', sessionId: 'sess-a' },
    parentSessionId: 'parent-1',
  });
  const rcptB = collab.observeToolResult({
    toolName: 'subagent',
    callId: 'c-b',
    args: { name: 'worker-b', prompt: `MODE:GROUP\n<material>\n${csvB}\n</material>` },
    result: { kind: 'activation', name: 'worker-b', sessionId: 'sess-b' },
    parentSessionId: 'parent-1',
  });

  collab.observeSubagentStart({ parentSessionId: 'parent-1', id: 'sess-a', runId: 'run-a1', name: 'worker-a' });
  collab.observeSubagentEnd({
    parentSessionId: 'parent-1',
    id: 'sess-a',
    runId: 'run-a1',
    name: 'worker-a',
    stopReason: 'end_turn',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify(outA ?? { sumAll: 183, dup001: 100 }) }],
  });

  collab.observeSubagentStart({ parentSessionId: 'parent-1', id: 'sess-b', runId: 'run-b1', name: 'worker-b' });
  collab.observeSubagentEnd({
    parentSessionId: 'parent-1',
    id: 'sess-b',
    runId: 'run-b1',
    name: 'worker-b',
    stopReason: 'end_turn',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify(outB ?? { byId: { '001': 100, '002': 83 }, sumFirst: 143 }) }],
  });

  assert.equal(collab.bindAssignment({ assignmentId: prepA.assignmentId, receiptRef: rcptA.receiptRef }).ok, true);
  assert.equal(collab.bindAssignment({ assignmentId: prepB.assignmentId, receiptRef: rcptB.receiptRef }).ok, true);

  return { pm, collab, exp, rs, planId: sk.planId, plan, a: prepA.assignmentId, b: prepB.assignmentId };
}

test('F1: rejects same-value aliasing (100 vs 183), supports explicit reproducible projections, and works on randomized values', () => {
  const fx = createCollabFixture({contractB: { sumAll: { sourcePath: 'byId', op: 'sum_values' }, dup001: { sourcePath: 'byId.001', op: 'field' } }});
  const csv = '001,60\n002,83\n001,40';

  // Tampered subtotal 100 cannot replace direct field sumAll=183 even though dup001=100 exists in output
  const badA = fx.collab.recordResultDelivery({
    assignmentId: fx.a,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    structuredOutput: { sumAll: 100, dup001: 100 },
    summary: 'sumAll=100, dup001=100',
    plan: fx.plan,
  });
  assert.equal(badA.ok, true);
  assert.equal(badA.entry.hostCorroborated, false);
  assert.ok(badA.entry.uncorroboratedFields.includes('sumAll'));

  // Heterogeneous output WITHOUT explicit projections is NOT silently sum-searched
  const plain = createCollabFixture();
  const noProjB = plain.collab.recordResultDelivery({
    assignmentId: plain.b,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183, dup001=100',
    plan: plain.plan,
  });
  assert.equal(noProjB.entry.hostCorroborated, false);
  assert.ok(noProjB.entry.uncorroboratedFields.includes('sumAll'));

  // Explicit pre-bound reproducible projections succeed with provenance
  const goodA = fx.collab.recordResultDelivery({
    assignmentId: fx.a,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183, dup001=100',
    plan: fx.plan,
  });
  const goodB = fx.collab.recordResultDelivery({
    assignmentId: fx.b,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    structuredOutput: { sumAll: 183, dup001: 100 },
    projections: {
      sumAll: { sourcePath: 'byId', op: 'sum_values', version: 1 },
      dup001: { sourcePath: 'byId.001', op: 'field', version: 1 },
    },
    summary: 'sumAll=183, dup001=100',
    plan: fx.plan,
  });
  assert.equal(goodA.entry.hostCorroborated, true);
  assert.equal(goodB.entry.hostCorroborated, true);
  assert.equal(goodB.entry.outputProvenance, 'host_observed_projection');

  const cmp = fx.collab.compareDeliverables({
    primaryAssignmentId: fx.a,
    primaryResultId: goodA.entry.resultId,
    peerAssignmentId: fx.b,
    peerResultId: goodB.entry.resultId,
    fields: ['sumAll', 'dup001'],
    plan: fx.plan,
  });
  assert.equal(cmp.ok, true);
  assert.equal(cmp.passed, true);
  assert.equal(cmp.independentEvidence, true);
  assert.equal(cmp.projectionsApplied.length, 2);
  assert.equal(cmp.projectionsApplied[0].sourceRunId, 'run-b1');
  assert.equal(cmp.projectionsApplied[0].sourcePath, 'byId');
  assert.equal(cmp.projectionsApplied[0].op, 'sum_values');

  // Randomized IDs & amounts (proves zero hardcoding)
  const rCsv = '007,19\n009,42\n007,11';
  const rFx = createCollabFixture({
    contractB: { grandTotal: { sourcePath: 'grouped', op: 'sum_values' }, id007: { sourcePath: 'grouped.007' } },
    csvA: rCsv,
    csvB: rCsv,
    outA: { grandTotal: 72, id007: 30 },
    outB: { grouped: { '007': 30, '009': 42 } },
  });
  const rA = rFx.collab.recordResultDelivery({
    assignmentId: rFx.a,
    goalVersion: 1,
    inputRef: 'rand_v1',
    inputMaterial: rCsv,
    structuredOutput: { grandTotal: 72, id007: 30 },
    summary: 'grandTotal=72',
    plan: rFx.plan,
  });
  const rB = rFx.collab.recordResultDelivery({
    assignmentId: rFx.b,
    goalVersion: 1,
    inputRef: 'rand_v1',
    inputMaterial: rCsv,
    structuredOutput: { grandTotal: 72, id007: 30 },
    projections: [
      { targetField: 'grandTotal', sourcePath: 'grouped', op: 'sum_values' },
      { targetField: 'id007', sourcePath: 'grouped.007', op: 'field' },
    ],
    summary: 'grandTotal=72',
    plan: rFx.plan,
  });
  const rCmp = rFx.collab.compareDeliverables({
    primaryAssignmentId: rFx.a,
    primaryResultId: rA.entry.resultId,
    peerAssignmentId: rFx.b,
    peerResultId: rB.entry.resultId,
    fields: ['grandTotal', 'id007'],
    plan: rFx.plan,
  });
  assert.equal(rCmp.passed, true);
  assert.equal(rCmp.independentEvidence, true);
});

test('F2: distinguishes inputIdentity (same / different / unknown), preserves leading zeros & order, and supports authorized transforms', () => {
  // 1. Different material with same inputRef & same totals -> inputIdentity: 'different'
  const csvA = '001,60\n002,83\n001,40';
  const csvB = '001,60\n003,83\n001,40';
  const fx = createCollabFixture({ csvA, csvB, outB: { sumAll: 183, dup001: 100 } });

  const dA = fx.collab.recordResultDelivery({
    assignmentId: fx.a,
    goalVersion: 1,
    inputRef: 'orders_csv_v1',
    inputMaterial: csvA,
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183',
    plan: fx.plan,
  });
  const dB = fx.collab.recordResultDelivery({
    assignmentId: fx.b,
    goalVersion: 1,
    inputRef: 'orders_csv_v1',
    inputMaterial: csvB,
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183',
    plan: fx.plan,
  });
  const cmpDiff = fx.collab.compareDeliverables({
    primaryAssignmentId: fx.a,
    primaryResultId: dA.entry.resultId,
    peerAssignmentId: fx.b,
    peerResultId: dB.entry.resultId,
    fields: ['sumAll', 'dup001'],
    plan: fx.plan,
  });
  assert.equal(cmpDiff.inputIdentity, 'different');
  assert.equal(cmpDiff.independentEvidence, false);
  const accDiff = fx.collab.acceptDeliverable({
    assignmentId: fx.a,
    resultId: dA.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    verificationRef: cmpDiff.verificationId,
    checkSummary: 'should fail',
    plan: fx.plan,
  });
  assert.equal(accDiff.ok, false);
  assert.equal(accDiff.code, 'INPUT_IDENTITY_UNVERIFIED');

  // 2. Missing inputMaterial -> inputIdentity: 'unknown'
  const fxUnk = createCollabFixture({ outB: { sumAll: 183, dup001: 100 } });
  const uA = fxUnk.collab.recordResultDelivery({
    assignmentId: fxUnk.a,
    goalVersion: 1,
    inputRef: 'orders_csv_v1',
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183',
    plan: fxUnk.plan,
  });
  const uB = fxUnk.collab.recordResultDelivery({
    assignmentId: fxUnk.b,
    goalVersion: 1,
    inputRef: 'orders_csv_v1',
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183',
    plan: fxUnk.plan,
  });
  const cmpUnk = fxUnk.collab.compareDeliverables({
    primaryAssignmentId: fxUnk.a,
    primaryResultId: uA.entry.resultId,
    peerAssignmentId: fxUnk.b,
    peerResultId: uB.entry.resultId,
    fields: ['sumAll', 'dup001'],
    plan: fxUnk.plan,
  });
  assert.equal(cmpUnk.inputIdentity, 'unknown');
  assert.equal(cmpUnk.independentEvidence, false);

  // 3. Leading zeros, row order, and duplicates produce distinct material hashes
  assert.notEqual(computeMaterialHash('001,60').materialHash, computeMaterialHash('1,60').materialHash);
  assert.notEqual(computeMaterialHash('001,60\n002,83').materialHash, computeMaterialHash('002,83\n001,60').materialHash);
  assert.notEqual(computeMaterialHash('001,60\n001,60').materialHash, computeMaterialHash('001,60').materialHash);

  // 4. Dispatched-prompt mismatch: claiming csvA for worker-b when worker-b actually received csvB
  const dBForged = fx.collab.recordResultDelivery({
    assignmentId: fx.b,
    goalVersion: 1,
    inputRef: 'orders_csv_v1',
    inputMaterial: csvA,
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'forged input material',
    plan: fx.plan,
  });
  assert.equal(dBForged.entry.inputDeliveredVerified, false);
  const cmpForged = fx.collab.compareDeliverables({
    primaryAssignmentId: fx.a,
    primaryResultId: dA.entry.resultId,
    peerAssignmentId: fx.b,
    peerResultId: dBForged.entry.resultId,
    fields: ['sumAll', 'dup001'],
    plan: fx.plan,
  });
  assert.equal(cmpForged.inputIdentity, 'different');
  assert.equal(cmpForged.independentEvidence, false);

  // 5. Authorized equivalence transform links normalized JSON to CSV hash
  const hashA = computeMaterialHash(csvA).materialHash;
  const jsonRows = '001,40\n001,60\n002,83';
  const fxTr = createCollabFixture({ csvA, csvB: jsonRows, outB: { sumAll: 183, dup001: 100 } });
  const trA = fxTr.collab.recordResultDelivery({
    assignmentId: fxTr.a,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csvA,
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183',
    plan: fxTr.plan,
  });
  const trB = fxTr.collab.recordResultDelivery({
    assignmentId: fxTr.b,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: jsonRows,
    inputTransform: { fromHash: hashA, basis: 'sorted_rows_equivalence', op: 'sort_rows' },
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183',
    plan: fxTr.plan,
  });
  const cmpTr = fxTr.collab.compareDeliverables({
    primaryAssignmentId: fxTr.a,
    primaryResultId: trA.entry.resultId,
    peerAssignmentId: fxTr.b,
    peerResultId: trB.entry.resultId,
    fields: ['sumAll', 'dup001'],
    plan: fxTr.plan,
  });
  assert.equal(cmpTr.inputIdentity, 'same');
  assert.equal(cmpTr.independentEvidence, true);
});

test('F3: class experience applicabilityDomain — out-of-domain leaves status unchanged, in-domain refutes, unverifiable downgrades to challenge, forget purges input facts', () => {
  const store = new ExperienceStore();
  const trSupport = store.recordTrace({
    capabilityId: 'gih_tokenize',
    version: '1.0.0',
    contractHash: 'h1',
    args: { input: { text: 'CANARY_ALPHA beta gamma' } },
    resultSummary: { words_length: 3 },
    ok: true,
    executed: true,
    executionOk: true,
  });
  const exp = store.recordExperience({
    taskContext: 'space-delimited text',
    capabilityId: 'gih_tokenize',
    actionDescription: 'tokenize text',
    observedResultDescription: '3 words',
    interpretationDescription: 'Texts containing a space yield >= 2 words',
    traceIds: [trSupport.trace_id],
    claimSpec: {
      field: 'words_length',
      operator: 'gte',
      expected: 2,
      scopeKind: 'class',
      applicability: 'texts containing a space',
      applicabilityDomain: { textContains: ' ' },
    },
  });
  assert.equal(exp.ok, true);

  // 1. Out-of-domain sample ('Red') -> status unchanged!
  const trOut = store.recordTrace({
    capabilityId: 'gih_tokenize',
    version: '1.0.0',
    contractHash: 'h1',
    args: { input: { text: 'Red' } },
    resultSummary: { words_length: 1 },
    ok: true,
    executed: true,
    executionOk: true,
  });
  const resOut = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: trOut.trace_id,
    conflictBasis: 'single word has 1 word',
  });
  assert.equal(resOut.ok, true);
  assert.equal(resOut.refuted, false);
  assert.equal(resOut.code, 'OUT_OF_APPLICABILITY_DOMAIN');
  assert.equal(resOut.status, 'unverified_hypothesis');

  // 2. Unverifiable applicabilityDomain -> downgrades to challenge
  const expUnv = store.recordExperience({
    taskContext: 'opaque domain',
    capabilityId: 'gih_tokenize',
    actionDescription: 'tokenize',
    observedResultDescription: '3 words',
    interpretationDescription: 'Opaque class claim',
    traceIds: [trSupport.trace_id],
    claimSpec: {
      field: 'words_length',
      operator: 'gte',
      expected: 2,
      scopeKind: 'class',
      applicabilityDomain: {},
    },
  });
  assert.equal(expUnv.ok, true);
  const resUnv = store.refuteExperience({
    id: expUnv.id,
    counterexampleTraceId: trOut.trace_id,
    conflictBasis: 'check',
  });
  assert.equal(resUnv.ok, true);
  assert.equal(resUnv.refuted, false);
  assert.equal(resUnv.downgradedTo, 'challenge');
  assert.equal(resUnv.code, 'APPLICABILITY_DOMAIN_UNVERIFIABLE');

  // 3. In-domain counterexample ('   ' contains space, yields 0 words) -> refutes!
  const trIn = store.recordTrace({
    capabilityId: 'gih_tokenize',
    version: '1.0.0',
    contractHash: 'h1',
    args: { input: { text: '   ' } },
    resultSummary: { words_length: 0 },
    ok: true,
    executed: true,
    executionOk: true,
  });
  const resIn = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: trIn.trace_id,
    conflictBasis: 'whitespace-only string contains spaces but 0 words',
  });
  assert.equal(resIn.ok, true);
  assert.equal(resIn.refuted, true);
  assert.equal(resIn.status, 'refuted');

  // 4. Forget scrubs private _traceInputFacts (no canary retention)
  store.forgetExperience({ id: expUnv.id });
  store.forgetExperience({ id: exp.id });
  assert.equal(store._traceInputFacts.has(trSupport.trace_id), false);
});

test('H-delayed deterministic convergence & isolation negatives (received-no-reply, unrelated follow-up run)', () => {
  const pm = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'p1' });
  const rs = new ReviewSessionManager({ planManager: pm, collaboration: collab });
  collab.attachReviewSession(rs);

  const sk = pm.sketchPlan({
    schemaVersion: 2,
    goal: { objective: 'Check sum' },
    roles: [{ id: 'a', duty: 'sum' }],
    tasks: [{ id: 't1', owner: 'a', output: 'sumAll' }],
  });
  pm.activatePlan({ planId: sk.planId });
  const rev = rs.prepareReview({ target: { kind: 'plan', planId: sk.planId }, scope: ['sumAll'] });

  // B starts, sends message m1 to A, and finishes BEFORE A observes or replies!
  collab.observeSubagentStart({ parentSessionId: 'p1', id: 'sess-b', runId: 'run-b1', name: 'reviewer-b' });
  collab.observePeerMessageEvent({
    parentSessionId: 'p1',
    senderSessionId: 'sess-b',
    senderRunId: 'run-b1',
    recipientSessionId: 'sess-a',
    messageId: 'm1',
    sourceKind: 'agent-message',
    sendSucceeded: true,
  });
  collab.observeSubagentEnd({
    parentSessionId: 'p1',
    id: 'sess-b',
    runId: 'run-b1',
    name: 'reviewer-b',
    stopReason: 'end_turn',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ reviewId: rev.reviewId, stance: 'disagree', summary: 'check' }) }],
  });

  // Immediately after B ends: sendSucceeded=true, recipientObserved=false, recipientReplied=false
  let st = rs.reviewStatus({ reviewId: rev.reviewId });
  assert.equal(st.judgments.length, 1);
  assert.equal(st.judgments[0].deliveryProof.sendSucceeded, true);
  assert.equal(st.judgments[0].deliveryProof.recipientObserved, false);
  assert.equal(st.judgments[0].deliveryProof.recipientReplied, false);

  // Negative 1: A observes message, ends with NO assistant output -> recipientObserved=true, recipientReplied=false
  collab.observePeerMessageEvent({
    parentSessionId: 'p1',
    senderSessionId: 'sess-b',
    recipientSessionId: 'sess-a',
    messageId: 'm1',
    sourceKind: 'agent-message',
    recipientObserved: true,
  });
  collab.observeSubagentStart({ parentSessionId: 'p1', id: 'sess-a', runId: 'run-a-empty', name: 'worker-a' });
  collab.observeSubagentEnd({
    parentSessionId: 'p1',
    id: 'sess-a',
    runId: 'run-a-empty',
    name: 'worker-a',
    stopReason: 'end_turn',
    lastAssistantMessage: [],
  });
  st = rs.reviewStatus({ reviewId: rev.reviewId });
  assert.equal(st.judgments[0].deliveryProof.recipientObserved, true);
  assert.equal(st.judgments[0].deliveryProof.recipientReplied, false);

  // Negative 2: A finishes an UNRELATED review run -> must NOT mark m1 as replied!
  collab.observeSubagentStart({ parentSessionId: 'p1', id: 'sess-a', runId: 'run-a-other', name: 'worker-a' });
  collab.observeSubagentEnd({
    parentSessionId: 'p1',
    id: 'sess-a',
    runId: 'run-a-other',
    name: 'worker-a',
    stopReason: 'end_turn',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ reviewId: 'rev_other_unrelated', stance: 'agree', summary: 'unrelated' }) }],
  });
  st = rs.reviewStatus({ reviewId: rev.reviewId });
  assert.equal(st.judgments[0].deliveryProof.recipientReplied, false);

  // Convergence: A finishes a real reply for this review -> live review_status immediately converges!
  collab.observeSubagentStart({ parentSessionId: 'p1', id: 'sess-a', runId: 'run-a2', name: 'worker-a' });
  collab.observeSubagentEnd({
    parentSessionId: 'p1',
    id: 'sess-a',
    runId: 'run-a2',
    name: 'worker-a',
    stopReason: 'end_turn',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ reviewId: rev.reviewId, stance: 'disagree', summary: 'defending 183' }) }],
  });
  st = rs.reviewStatus({ reviewId: rev.reviewId });
  const bJdg = st.judgments.find((j) => j.hostMetadata?.authorSessionId === 'sess-b');
  assert.equal(bJdg.deliveryProof.recipientObserved, true);
  assert.equal(bJdg.deliveryProof.recipientReplied, true);
  assert.equal(bJdg.deliveryProof.replyRunId, 'run-a2');
});

test('T1, T2, T3, T4, T5: live independentValueMatch, scoped opKey conflict, revision concurrency, target delivery isolation, and strict JSON extraction', () => {
  const fx = createCollabFixture({ outB: { sumAll: 183, dup001: 100 } });
  const csv = '001,60\n002,83\n001,40';

  const dA = fx.collab.recordResultDelivery({
    assignmentId: fx.a,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183, dup001=100',
    plan: fx.plan,
  });
  const dB = fx.collab.recordResultDelivery({
    assignmentId: fx.b,
    goalVersion: 1,
    inputRef: 'orders_v1',
    inputMaterial: csv,
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183, dup001=100',
    plan: fx.plan,
  });

  // T1: prepare_review -> compare_deliverables -> review_status reflects independentValueMatch live
  const rev = fx.rs.prepareReview({
    target: { kind: 'deliverable', assignmentId: fx.a, resultId: dA.entry.resultId },
    scope: ['sumAll', 'dup001'],
    opKey: 'prep-1',
  });
  assert.equal(rev.ok, true);
  assert.equal(rev.revision, 1);

  // T2 on prepare_review: same opKey with different payload -> OP_KEY_CONFLICT
  const prepConflict = fx.rs.prepareReview({
    target: { kind: 'deliverable', assignmentId: fx.a, resultId: dA.entry.resultId },
    scope: ['sumAll'],
    opKey: 'prep-1',
  });
  assert.equal(prepConflict.ok, false);
  assert.equal(prepConflict.code, 'OP_KEY_CONFLICT');

  // T1: partial comparison -> established remains false
  const cmpPartial = fx.collab.compareDeliverables({
    primaryAssignmentId: fx.a,
    primaryResultId: dA.entry.resultId,
    peerAssignmentId: fx.b,
    peerResultId: dB.entry.resultId,
    fields: ['sumAll'],
    plan: fx.plan,
  });
  assert.equal(cmpPartial.coverageScope, 'partial');
  let st = fx.rs.reviewStatus({ reviewId: rev.reviewId });
  assert.equal(st.evidenceTiers.independentValueMatch.established, false);

  // T1: full comparison -> established flips to true!
  const cmpFull = fx.collab.compareDeliverables({
    primaryAssignmentId: fx.a,
    primaryResultId: dA.entry.resultId,
    peerAssignmentId: fx.b,
    peerResultId: dB.entry.resultId,
    fields: ['sumAll', 'dup001'],
    plan: fx.plan,
  });
  assert.equal(cmpFull.passed, true);
  assert.equal(cmpFull.independentEvidence, true);
  st = fx.rs.reviewStatus({ reviewId: rev.reviewId });
  assert.equal(st.evidenceTiers.independentValueMatch.established, true);
  assert.equal(st.evidenceTiers.independentValueMatch.verificationId, cmpFull.verificationId);
  assert.equal(st.evidenceTiers.independentValueMatch.inputIdentity, 'same');

  // T2 on record_judgment: replay same payload -> idempotentReplay, different payload -> OP_KEY_CONFLICT
  const j1 = fx.rs.recordJudgment({ reviewId: rev.reviewId, opKey: 'j-op', stance: 'disagree', summary: 'Keep first' });
  assert.equal(j1.ok, true);
  assert.equal(j1.revision, 2);
  const j1Replay = fx.rs.recordJudgment({ reviewId: rev.reviewId, opKey: 'j-op', stance: 'disagree', summary: 'Keep first' });
  assert.equal(j1Replay.ok, true);
  assert.equal(j1Replay.idempotentReplay, true);
  const j1Conflict = fx.rs.recordJudgment({ reviewId: rev.reviewId, opKey: 'j-op', stance: 'disagree', summary: 'Include all rows' });
  assert.equal(j1Conflict.ok, false);
  assert.equal(j1Conflict.code, 'OP_KEY_CONFLICT');

  // T3: stale expectedRevision on close_review -> REVIEW_REVISION_CONFLICT with unseen dissents
  const staleClose = fx.rs.closeReview({ reviewId: rev.reviewId, expectedRevision: 1, reason: 'stale close' });
  assert.equal(staleClose.ok, false);
  assert.equal(staleClose.code, 'REVIEW_REVISION_CONFLICT');
  assert.equal(staleClose.actualRevision, 2);
  assert.equal(staleClose.unresolvedDissents.length, 1);

  // T1 invalidation: bumping goal version makes independentValueMatch false
  fx.pm.revisePlan({
    planId: fx.planId,
    expectedRevision: fx.plan.revision,
    changes: { updateGoal: { objective: 'Keep first per ID only' } },
    reason: 'goal changed',
  });
  st = fx.rs.reviewStatus({ reviewId: rev.reviewId });
  assert.equal(st.staleness.stale, true);
  assert.equal(st.evidenceTiers.independentValueMatch.established, false);

  // Fresh close with current revision succeeds
  const okClose = fx.rs.closeReview({ reviewId: rev.reviewId, expectedRevision: 2, reason: 'acknowledged', opKey: 'close-1' });
  assert.equal(okClose.ok, true);
  assert.equal(okClose.revision, 3);
  const closeConflict = fx.rs.closeReview({ reviewId: rev.reviewId, expectedRevision: 2, reason: 'different reason', opKey: 'close-1' });
  assert.equal(closeConflict.ok, false);
  assert.equal(closeConflict.code, 'OP_KEY_CONFLICT');

  // T5: strict bounded JSON extraction
  assert.equal(
    extractBoundedReviewPayload([{ type: 'text', text: `Do not adopt: {"reviewId":"${rev.reviewId}","summary":"ok","stance":"agree"}` }]),
    null
  );
  assert.equal(
    extractBoundedReviewPayload([{ type: 'text', text: '```json\n{"reviewId":"rev_1","summary":"a"}\n```\n```json\n{"reviewId":"rev_2","summary":"b"}\n```' }]),
    null
  );
  const soleFenced = extractBoundedReviewPayload([
    { type: 'text', text: '```json\n{"reviewId":"rev_1","stance":"disagree","summary":"fenced ok"}\n```' },
  ]);
  assert.equal(soleFenced?.reviewId, 'rev_1');
  assert.equal(soleFenced?.stance, 'disagree');
});

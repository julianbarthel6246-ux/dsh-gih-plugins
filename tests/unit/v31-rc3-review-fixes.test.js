import test from 'node:test';
import assert from 'node:assert/strict';
import { CapabilityRegistry } from '../../src/capability-registry.js';
import { LightGuard } from '../../src/light-guard.js';
import { ExperienceStore } from '../../src/experience-store.js';
import { OrganizationInterface } from '../../src/organization-interface.js';

function makeOrg() {
  const registry = new CapabilityRegistry();
  const guard = new LightGuard();
  const experience = new ExperienceStore();
  return new OrganizationInterface({ registry, guard, experience });
}

function sketchTwoRoles(org, planId, objective = '订单 CSV 核对（保留全部行）') {
  const sk = org.handleOrgManage('sketch_org', {
    schemaVersion: 2,
    planId,
    goal: { objective },
    roles: [
      { id: 'worker_a', duty: '逐行求和' },
      { id: 'worker_b', duty: '分组复核' },
    ],
    relations: [{ relationId: 'r1', from: 'worker_b', to: 'worker_a', kind: 'reviews' }],
    tasks: [
      { id: 't_a', owner: 'worker_a', output: '逐行合计' },
      { id: 't_b', owner: 'worker_b', output: '分组复核' },
    ],
  });
  assert.equal(sk.ok, true);
  assert.equal(org.handleOrgManage('activate_org', { planId }).ok, true);
  return sk;
}

// =============================================================================
// Section 2: Independent verification must bind to current deliverable content
// =============================================================================

test('RC3-S2.1: Path B compare_deliverables passes for matching 183, rejects tampered 999, inputRef mismatch, and same-session non-independence', () => {
  const org = makeOrg();
  sketchTwoRoles(org, 'plan-cmp');

  const prepA = org.handleOrgManage('prepare_assignment', { planId: 'plan-cmp', taskId: 't_a' });
  const prepB = org.handleOrgManage('prepare_assignment', { planId: 'plan-cmp', taskId: 't_b' });

  const rcptA = org.collaboration.observeToolResult({ toolName: 'subagent', callId: 'cA', args: { prompt: 'MODE:A\n<material>\n001,60\n002,83\n001,40\n</material>' }, result: { kind: 'activation', name: 'wA', id: 'sess_A' } });
  const rcptB = org.collaboration.observeToolResult({ toolName: 'subagent', callId: 'cB', args: { prompt: 'MODE:B\n<material>\n001,60\n002,83\n001,40\n</material>' }, result: { kind: 'activation', name: 'wB', id: 'sess_B' } });
  org.collaboration.observeSubagentStart({ runId: 'run_A', id: 'sess_A', name: 'wA' });
  org.collaboration.observeSubagentEnd({
    runId: 'run_A',
    id: 'sess_A',
    name: 'wA',
    stopReason: 'completed',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ sumAll: 183, dup001: 100 }) }],
  });
  org.collaboration.observeSubagentStart({ runId: 'run_B', id: 'sess_B', name: 'wB' });
  org.collaboration.observeSubagentEnd({
    runId: 'run_B',
    id: 'sess_B',
    name: 'wB',
    stopReason: 'completed',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ sumAll: 183, dup001: 100 }) }],
  });

  assert.equal(org.handleOrgManage('bind_assignment', { assignmentId: prepA.assignmentId, receiptRef: rcptA.receiptRef }).ok, true);
  assert.equal(org.handleOrgManage('bind_assignment', { assignmentId: prepB.assignmentId, receiptRef: rcptB.receiptRef }).ok, true);

  const dGoodA = org.handleOrgManage('record_deliverable', {
    assignmentId: prepA.assignmentId,
    goalVersion: 1,
    inputRef: 'orders_csv_v1', inputMaterial: '001,60\n002,83\n001,40',
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'sumAll=183, dup001=100',
  });
  const dTamperedA = org.handleOrgManage('record_deliverable', {
    assignmentId: prepA.assignmentId,
    goalVersion: 1,
    inputRef: 'orders_csv_v1', inputMaterial: '001,60\n002,83\n001,40',
    structuredOutput: { sumAll: 999, dup001: 100 },
    summary: 'sumAll=999, dup001=100',
  });
  const dGoodB = org.handleOrgManage('record_deliverable', {
    assignmentId: prepB.assignmentId,
    goalVersion: 1,
    inputRef: 'orders_csv_v1', inputMaterial: '001,60\n002,83\n001,40',
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'groupSumAll=183, dup001=100',
  });
  const dOtherInputB = org.handleOrgManage('record_deliverable', {
    assignmentId: prepB.assignmentId,
    goalVersion: 1,
    inputRef: 'orders_csv_v2_different',
    structuredOutput: { sumAll: 183, dup001: 100 },
    summary: 'different input',
  });

  // Tampered 999 vs genuine 183 -> compare_deliverables returns passed=false, accept_deliverable rejected, NO accepted flag
  const cmpBad = org.handleOrgManage('compare_deliverables', {
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dTamperedA.entry.resultId,
    peerAssignmentId: prepB.assignmentId,
    peerResultId: dGoodB.entry.resultId,
    fields: ['sumAll', 'dup001'],
  });
  assert.equal(cmpBad.ok, true);
  assert.equal(cmpBad.passed, false);
  const accBad = org.handleOrgManage('accept_deliverable', {
    assignmentId: prepA.assignmentId,
    resultId: dTamperedA.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    verificationRef: cmpBad.verificationId,
    checkSummary: '尝试放行 999',
  });
  assert.equal(accBad.ok, false);
  assert.equal(accBad.code, 'VERIFICATION_FAILED');
  assert.equal(org.handleOrgManage('org_status', { planId: 'plan-cmp' }).assignments[0].accepted, false);

  // Different inputRef -> rejected
  const cmpDiffInput = org.handleOrgManage('compare_deliverables', {
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dGoodA.entry.resultId,
    peerAssignmentId: prepB.assignmentId,
    peerResultId: dOtherInputB.entry.resultId,
    fields: ['sumAll'],
  });
  assert.equal(cmpDiffInput.ok, false);
  assert.equal(cmpDiffInput.code, 'INPUT_REF_MISMATCH');

  // Same session comparing against itself -> rejected
  const cmpSameSession = org.handleOrgManage('compare_deliverables', {
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dGoodA.entry.resultId,
    peerAssignmentId: prepA.assignmentId,
    peerResultId: dGoodA.entry.resultId,
    fields: ['sumAll'],
  });
  assert.equal(cmpSameSession.ok, false);
  assert.equal(cmpSameSession.code, 'NON_INDEPENDENT_PRODUCERS');

  // Genuine 183 vs 183 -> passes, but cannot be reused to accept tampered 999!
  const cmpGood = org.handleOrgManage('compare_deliverables', {
    primaryAssignmentId: prepA.assignmentId,
    primaryResultId: dGoodA.entry.resultId,
    peerAssignmentId: prepB.assignmentId,
    peerResultId: dGoodB.entry.resultId,
    fields: ['sumAll', 'dup001'],
  });
  assert.equal(cmpGood.ok, true);
  assert.equal(cmpGood.passed, true);

  const crossReuse = org.handleOrgManage('accept_deliverable', {
    assignmentId: prepA.assignmentId,
    resultId: dTamperedA.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    verificationRef: cmpGood.verificationId,
    checkSummary: '拿 183 的比对证明去验收 999',
  });
  assert.equal(crossReuse.ok, false);
  assert.equal(crossReuse.code, 'VERIFICATION_CONTENT_MISMATCH');

  const accGood = org.handleOrgManage('accept_deliverable', {
    assignmentId: prepA.assignmentId,
    resultId: dGoodA.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    verificationRef: cmpGood.verificationId,
    checkSummary: '独立结构化比对 sumAll=183, dup001=100 一致',
  });
  assert.equal(accGood.ok, true);
  assert.equal(accGood.acceptance.contentHash, dGoodA.entry.contentHash);
});

test('RC3-S2.2: Path A rejects unrelated plan receipt, old goalVersion run, interrupted verifier, and inconsistent checks', () => {
  const org = makeOrg();
  sketchTwoRoles(org, 'plan-main');
  sketchTwoRoles(org, 'plan-other', '完全无关的另一个任务');

  const prepMainA = org.handleOrgManage('prepare_assignment', { planId: 'plan-main', taskId: 't_a' });
  const prepOtherA = org.handleOrgManage('prepare_assignment', { planId: 'plan-other', taskId: 't_a' });

  const rcptMain = org.collaboration.observeToolResult({ toolName: 'subagent', callId: 'm1', result: { kind: 'activation', name: 'mainW', id: 'sess_main' } });
  const rcptOther = org.collaboration.observeToolResult({ toolName: 'subagent', callId: 'o1', result: { kind: 'activation', name: 'otherW', id: 'sess_other' } });
  org.collaboration.observeSubagentStart({ runId: 'run_main', id: 'sess_main', name: 'mainW' });
  org.collaboration.observeSubagentEnd({ runId: 'run_main', id: 'sess_main', name: 'mainW', stopReason: 'completed' });
  org.collaboration.observeSubagentStart({ runId: 'run_other', id: 'sess_other', name: 'otherW' });
  org.collaboration.observeSubagentEnd({ runId: 'run_other', id: 'sess_other', name: 'otherW', stopReason: 'completed' });

  assert.equal(org.handleOrgManage('bind_assignment', { assignmentId: prepMainA.assignmentId, receiptRef: rcptMain.receiptRef }).ok, true);
  assert.equal(org.handleOrgManage('bind_assignment', { assignmentId: prepOtherA.assignmentId, receiptRef: rcptOther.receiptRef }).ok, true);

  const d1 = org.handleOrgManage('record_deliverable', {
    assignmentId: prepMainA.assignmentId,
    goalVersion: 1,
    structuredOutput: { sumAll: 183 },
    summary: '183',
  });

  // Unrelated plan's run/receipt MUST be rejected
  const unrelatedAtt = org.handleOrgManage('record_verification', {
    assignmentId: prepMainA.assignmentId,
    resultId: d1.entry.resultId,
    verifierRunId: 'run_other',
    checks: [{ name: 'sumAll', passed: true }],
    passed: true,
  });
  assert.equal(unrelatedAtt.ok, false);
  assert.equal(unrelatedAtt.code, 'UNRELATED_VERIFIER_SCOPE');
  assert.equal(org.handleOrgManage('org_status', { planId: 'plan-main' }).assignments[0].accepted, false);

  // Interrupted verifier run MUST be rejected
  org.collaboration.observeSubagentStart({ runId: 'run_int', id: 'sess_int', name: 'intW' });
  org.collaboration.observeSubagentEnd({ runId: 'run_int', id: 'sess_int', name: 'intW', stopReason: 'aborted' });
  const intAtt = org.handleOrgManage('record_verification', {
    assignmentId: prepMainA.assignmentId,
    resultId: d1.entry.resultId,
    verifierRunId: 'run_int',
    checks: [{ name: 'sumAll', passed: true }],
    passed: true,
  });
  assert.equal(intAtt.ok, false);
  assert.equal(intAtt.code, 'VERIFIER_RUN_INTERRUPTED');

  // Inconsistent checks (passed:true while a check has passed:false) MUST be rejected
  org.collaboration.observeSubagentStart({ runId: 'run_v1', id: 'sess_v1', name: 'v1W' });
  org.collaboration.observeSubagentEnd({ runId: 'run_v1', id: 'sess_v1', name: 'v1W', stopReason: 'completed' });
  const badChecks = org.handleOrgManage('record_verification', {
    assignmentId: prepMainA.assignmentId,
    resultId: d1.entry.resultId,
    verifierRunId: 'run_v1',
    checks: [{ name: 'sumAll', passed: false, expected: 183, actual: 999 }],
    passed: true,
  });
  assert.equal(badChecks.ok, false);
  assert.equal(badChecks.code, 'INCONSISTENT_VERIFICATION_CHECKS');

  // Coordinator self_check remains valid and is labeled self_check (never independent_verification)
  const selfOk = org.handleOrgManage('accept_deliverable', {
    assignmentId: prepMainA.assignmentId,
    resultId: d1.entry.resultId,
    passed: true,
    verificationType: 'self_check',
    checkSummary: '协调者自查 183',
  });
  assert.equal(selfOk.ok, true);
  assert.equal(selfOk.acceptance.verificationType, 'self_check');
});

// =============================================================================
// Section 3: Cannot swap original proposition during refute_experience
// =============================================================================

test('RC3-S3.1: Reviewer experience-review counterexample — free-text experience cannot be falsely refuted by expected=3 OR expected=4', () => {
  const store = new ExperienceStore();
  const tr1 = store.recordTrace({
    capabilityId: 'gih_word_stats',
    version: '1.0.0',
    contractHash: 'h1',
    ok: true,
    resultSummary: { wordCount: 3, uniqueWords: 2 },
  });
  const tr2 = store.recordTrace({
    capabilityId: 'gih_word_stats',
    version: '1.0.0',
    contractHash: 'h1',
    ok: true,
    resultSummary: { wordCount: 3, uniqueWords: 2 },
  });

  // Free-text experience (no claimSpec) — must remain allowed
  const exp = store.recordExperience({
    taskContext: 'word stats review',
    capabilityId: 'gih_word_stats',
    actionDescription: 'run gih_word_stats on Red blue RED',
    observedResultDescription: 'wordCount=3, uniqueWords=2',
    interpretationDescription: 'Red blue RED yields exactly 3 words',
    traceIds: [tr1.trace_id],
  });
  assert.equal(exp.ok, true);
  assert.equal(exp.experience.claimSpec, null);

  for (const expected of [3, 4]) {
    const res = store.refuteExperience({
      id: exp.id,
      counterexampleTraceId: tr2.trace_id,
      conflictBasis: `test expected=${expected}`,
      independentCheck: { field: 'wordCount', operator: 'eq', expected },
    });
    assert.equal(res.ok, true);
    assert.equal(res.refuted, false, `expected=${expected} must NOT refute free-text experience`);
    assert.equal(res.status, 'unverified_hypothesis');
    assert.equal(res.downgradedTo, 'challenge');
    assert.equal(res.code, 'UNSTRUCTURED_EXPERIENCE_REQUIRES_REVIEW');
    assert.equal(res.disputed, true);
  }
});

test('RC3-S3.2: Structured claimSpec validates at registration, rejects swapped metric/operator/expected, routes applicability mismatch to scope_changed, and refutes true contradiction', () => {
  const store = new ExperienceStore();
  const trOk = store.recordTrace({
    capabilityId: 'gih_word_stats',
    version: '1.0.0',
    contractHash: 'h1',
    ok: true,
    resultSummary: { wordCount: 3, uniqueWords: 2 },
  });

  // 1) Registration rejects claimSpec contradicted by supporting trace
  const badReg = store.recordExperience({
    taskContext: 'bad registration',
    capabilityId: 'gih_word_stats',
    actionDescription: 'run gih_word_stats',
    observedResultDescription: 'wordCount=3',
    interpretationDescription: 'falsely claims wordCount=99',
    claimSpec: { metric: 'wordCount', operator: 'eq', expected: 99 },
    traceIds: [trOk.trace_id],
  });
  assert.equal(badReg.ok, false);
  assert.equal(badReg.code, 'CLAIM_NOT_SUPPORTED_BY_EVIDENCE');

  // 2) Valid registration with metric + applicability
  const exp = store.recordExperience({
    taskContext: 'ascii word count',
    capabilityId: 'gih_word_stats',
    actionDescription: 'run gih_word_stats',
    observedResultDescription: 'wordCount=3',
    interpretationDescription: 'ASCII 3-word phrase yields wordCount=3',
    claimSpec: { metric: 'wordCount', operator: 'eq', expected: 3, applicability: 'ascii_whitespace' },
    traceIds: [trOk.trace_id],
  });
  assert.equal(exp.ok, true);

  const trSame = store.recordTrace({
    capabilityId: 'gih_word_stats',
    version: '1.0.0',
    contractHash: 'h1',
    ok: true,
    resultSummary: { wordCount: 3, uniqueWords: 2 },
  });

  // 3) Swapping expected (3 -> 4) rejected with CLAIM_SPEC_MISMATCH
  const swapExpected = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: trSame.trace_id,
    conflictBasis: '偷换期望值 3 -> 4',
    independentCheck: { field: 'wordCount', operator: 'eq', expected: 4 },
  });
  assert.equal(swapExpected.ok, false);
  assert.equal(swapExpected.code, 'CLAIM_SPEC_MISMATCH');

  // 4) Swapping metric (wordCount -> uniqueWords) rejected with CLAIM_SPEC_MISMATCH
  const swapMetric = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: trSame.trace_id,
    conflictBasis: '偷换指标 wordCount -> uniqueWords',
    independentCheck: { field: 'uniqueWords', operator: 'eq', expected: 3 },
  });
  assert.equal(swapMetric.ok, false);
  assert.equal(swapMetric.code, 'CLAIM_SPEC_MISMATCH');

  // 5) Swapping operator (eq -> gt) rejected with CLAIM_SPEC_MISMATCH
  const swapOp = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: trSame.trace_id,
    conflictBasis: '偷换操作符 eq -> gt',
    independentCheck: { field: 'wordCount', operator: 'gt', expected: 3 },
  });
  assert.equal(swapOp.ok, false);
  assert.equal(swapOp.code, 'CLAIM_SPEC_MISMATCH');

  // 6) Same claim satisfied by trace -> downgraded to challenge, NOT refuted
  const satisfied = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: trSame.trace_id,
    conflictBasis: '同结果不构成反例',
  });
  assert.equal(satisfied.ok, true);
  assert.equal(satisfied.refuted, false);
  assert.equal(satisfied.downgradedTo, 'challenge');

  // 7) Different applicability -> routed to scope_changed (stale), NOT refuted
  const trCjk = store.recordTrace({
    capabilityId: 'gih_word_stats',
    version: '1.0.0',
    contractHash: 'h1',
    ok: true,
    resultSummary: { wordCount: 1, uniqueWords: 1 },
  });
  const diffApp = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: trCjk.trace_id,
    applicability: 'cjk_no_space',
    conflictBasis: '无空格中文不在 ascii_whitespace 适用范围内',
  });
  assert.equal(diffApp.ok, true);
  assert.equal(diffApp.refuted, false);
  assert.equal(diffApp.downgradedTo, 'scope_changed');
  assert.equal(diffApp.code, 'APPLICABILITY_MISMATCH');
  assert.equal(diffApp.applicabilityFlags.stale, true);

  // 8) Same metric + same applicability + true contradiction (wordCount=1 != 3) -> REFUTED!
  const trTrueCe = store.recordTrace({
    capabilityId: 'gih_word_stats',
    version: '1.0.0',
    contractHash: 'h1',
    ok: true,
    resultSummary: { wordCount: 1, uniqueWords: 1 },
  });
  const trueRefute = store.refuteExperience({
    id: exp.id,
    counterexampleTraceId: trTrueCe.trace_id,
    applicability: 'ascii_whitespace',
    conflictBasis: '同适用条件下实测 wordCount=1，违背原命题 wordCount===3',
  });
  assert.equal(trueRefute.ok, true);
  assert.equal(trueRefute.refuted, true);
  assert.equal(trueRefute.status, 'refuted');
});

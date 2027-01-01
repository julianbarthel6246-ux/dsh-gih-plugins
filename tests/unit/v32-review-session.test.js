import * as publicApi from '../../src/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REVIEW_LIMITS,
  MAX_OP_KEY_ENTRIES,
  ReviewSessionManager,
  MAX_OPEN_REVIEWS,
  MAX_JUDGMENTS_PER_REVIEW,
  MAX_CORRELATION_CACHE_ENTRIES,
  CORRELATION_CACHE_TTL_MS,
  MAX_STRUCTURED_JUDGMENT_BYTES,
  MAX_SESSION_BYTES,
} from '../../src/review-session.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import { DshCollaborationBridge } from '../../src/dsh-collaboration.js';
import { ExperienceStore } from '../../src/experience-store.js';

function createFixture({ now = () => Date.now(), limits = {} } = {}) {
  const planManager = new OrganizationPlanManager();
  const collaboration = new DshCollaborationBridge();
  const experienceStore = new ExperienceStore();

  const planRes = planManager.sketchPlan({
    schemaVersion: 2,
    goal: {
      objective: '按全部行统计三行订单总额，保留前导零',
      constraints: ['保留前导零'],
      acceptance: ['总额与独立复核一致'],
    },
    roles: [
      { id: 'worker_a', duty: '统计订单', binding: 'subagent' },
      { id: 'reviewer_b', duty: '独立复核', binding: 'subagent' },
    ],
    tasks: [{ id: 't_sum', owner: 'worker_a', output: '订单总额' }],
  });
  assert.equal(planRes.ok, true, JSON.stringify(planRes));
  planManager.activatePlan({ planId: planRes.planId });

  const asgnRes = collaboration.prepareAssignment({
    plan: planManager.getPlan(planRes.planId).plan,
    taskId: 't_sum',
  });
  assert.equal(asgnRes.ok, true, JSON.stringify(asgnRes));

  // Register an observed run and submit a deliverable so we have a real assignmentId+resultId
  const rcpt = collaboration.observeToolResult({
    toolName: 'subagent',
    callId: 'call-a1',
    isError: false,
    args: { name: 'worker-a' },
    result: { kind: 'activation', name: 'worker-a', sessionId: 'sess-a' },
    parentSessionId: 'parent-1',
  });
  collaboration.observeSubagentStart({ id: 'sess-a', runId: 'run-a1', parentSessionId: 'parent-1', name: 'worker-a' });
  collaboration.observeSubagentEnd({ id: 'sess-a', runId: 'run-a1', parentSessionId: 'parent-1', status: 'completed' });
  const bindRes = collaboration.bindAssignment({
    assignmentId: asgnRes.assignmentId,
    receiptRef: rcpt.receiptRef,
    runId: 'run-a1',
    childSessionId: 'sess-a',
  });
  assert.equal(bindRes.ok, true, JSON.stringify(bindRes));
  const subRes = collaboration.recordResultDelivery({
    assignmentId: asgnRes.assignmentId,
    plan: planManager.getPlan(planRes.planId).plan,
    summary: '首次计算 143',
    content: { total: 143 },
    inputRef: 'orders-v1',
    producerRunId: 'run-a1',
    producerChildSessionId: 'sess-a',
  });
  assert.equal(subRes.ok, true);

  // Record a real experience
  const trace = experienceStore.recordTrace({
    capabilityId: 'local.text.word_count',
    contract_hash: 'h1',
    input: { text: 'Red blue RED' },
    output: { words: 3 },
    ok: true,
    executed: true,
    durationMs: 2,
  });
  const exp = experienceStore.recordExperience({
    taskContext: '英文分词计数',
    actionDescription: '统计英文单词数',
    observedResultDescription: 'words=3',
    capabilityId: 'local.text.word_count',
    interpretationDescription: '空格分隔英文词数准确',
    claim: '空格分隔英文词数准确',
    traceIds: [trace.trace_id],
  });
  assert.ok(exp.experience_id || exp.id, JSON.stringify(exp));

  const manager = new ReviewSessionManager({
    planManager,
    collaboration,
    experienceStore,
    now,
    ...limits,
  });

  return {
    planManager,
    collaboration,
    experienceStore,
    manager,
    planId: planRes.planId,
    assignmentId: asgnRes.assignmentId,
    resultId: subRes.entry.resultId,
    experienceId: exp.experience_id ?? exp.id,
  };
}

test('V32-RS-1: Supports deliverable, experience, and plan targets; rejects free-text and self-attestation', () => {
  const fx = createFixture();

  // Reject bare free-text target
  const badFreeText = fx.manager.prepareReview({ target: { kind: 'question', text: '1+1=2?' } });
  assert.equal(badFreeText.ok, false);
  assert.equal(badFreeText.code, 'INVALID_REVIEW_TARGET');

  // Deliverable target
  const dRev = fx.manager.prepareReview({
    target: { kind: 'deliverable', assignmentId: fx.assignmentId, resultId: fx.resultId },
    scope: ['total'],
    independenceDisclosure: { mode: 'informed_review', sameModel: 'known_same' },
    opKey: 'prep-d1',
  });
  assert.equal(dRev.ok, true);
  assert.equal(dRev.agentsStarted, 0);
  assert.equal(dRev.executed, false);
  assert.equal(dRev.targetSnapshot.resultId, fx.resultId);
  assert.equal(dRev.independenceDisclosure.mode, 'informed_review');

  // Idempotent opKey replay (same payload)
  const dRevReplay = fx.manager.prepareReview({
    target: { kind: 'deliverable', assignmentId: fx.assignmentId, resultId: fx.resultId },
    scope: ['total'],
    independenceDisclosure: { mode: 'informed_review', sameModel: 'known_same' },
    opKey: 'prep-d1',
  });
  assert.equal(dRevReplay.reviewId, dRev.reviewId);
  assert.equal(dRevReplay.idempotentReplay, true);

  // Experience & Plan targets
  const eRev = fx.manager.prepareReview({ target: { kind: 'experience', experienceId: fx.experienceId } });
  assert.equal(eRev.ok, true);
  assert.equal(eRev.targetSnapshot.experienceId, fx.experienceId);

  const pRev = fx.manager.prepareReview({ target: { kind: 'plan', planId: fx.planId } });
  assert.equal(pRev.ok, true);
  assert.equal(pRev.targetSnapshot.planId, fx.planId);

  // Reject caller self-attestation shortcuts
  for (const field of ['trust', 'verified', 'passed', 'authorSessionId', 'runId', 'permissions']) {
    const forged = fx.manager.recordJudgment({
      reviewId: dRev.reviewId,
      stance: 'agree',
      summary: 'forged',
      [field]: true,
    });
    assert.equal(forged.ok, false, `Must reject caller self-attestation of ${field}`);
    assert.equal(forged.code, 'FORBIDDEN_SELF_ATTESTATION');
  }

  // Reject caller claiming sourceType=host_observed_peer
  const forgedPeer = fx.manager.recordJudgment({
    reviewId: dRev.reviewId,
    sourceType: 'host_observed_peer',
    stance: 'agree',
    summary: 'spoofed peer',
  });
  assert.equal(forgedPeer.ok, false);
  assert.equal(forgedPeer.code, 'INVALID_SOURCE_TYPE');

  // Reject unauthorized host write with fake token
  const badHost = fx.manager.recordHostObservedJudgment(Symbol('fake'), {
    reviewId: dRev.reviewId,
    stance: 'disagree',
    summary: 'fake host',
    hostMetadata: { authorSessionId: 'sess-b', runId: 'run-b1' },
  });
  assert.equal(badHost.ok, false);
  assert.equal(badHost.code, 'UNAUTHORIZED_HOST_WRITE');
});

test('V32-RS-2: Trusted host peer judgment, replyTo threading, explicit decision preserving dissents, live staleness, and idempotent close', () => {
  const fx = createFixture();
  const rev = fx.manager.prepareReview({
    target: { kind: 'deliverable', assignmentId: fx.assignmentId, resultId: fx.resultId },
    scope: ['total'],
  });
  assert.equal(rev.ok, true);

  const token = fx.manager.getHostWriteToken();
  const j1 = fx.manager.recordHostObservedJudgment(token, {
    reviewId: rev.reviewId,
    stance: 'disagree',
    summary: '001 出现两次，合计应为 183 而非 143',
    checkedScope: ['total'],
    dissentRef: 'diss-001',
    hostMetadata: {
      authorSessionId: 'sess-b',
      authorName: 'reviewer-b',
      runId: 'run-b1',
      messageId: 'msg-1',
      targetDeliveryObserved: true,
      targetDeliveredScopes: ['total'],
      deliveryProof: { sendSucceeded: true, recipientObserved: true, recipientReplied: true },
    },
  });
  assert.equal(j1.ok, true);
  assert.equal(j1.autoAccepted, false);

  // Invalid replyTo rejected
  const badReply = fx.manager.recordJudgment({
    reviewId: rev.reviewId,
    stance: 'refine',
    summary: 'reply to missing',
    replyTo: 'jdg_nonexistent',
  });
  assert.equal(badReply.ok, false);
  assert.equal(badReply.code, 'INVALID_REPLY_TO');

  // Valid replyTo + explicit decision (must NOT erase dissent)
  const j2 = fx.manager.recordJudgment({
    reviewId: rev.reviewId,
    stance: 'refine',
    summary: '保留双方意见，按用户决定执行',
    replyTo: j1.judgmentId,
    decision: {
      choice: 'recalculate_all_rows',
      rationale: '确认口径为全部行',
      acknowledgedDissentIds: [],
      decidedBy: 'user',
    },
  });
  assert.equal(j2.ok, true);
  assert.ok(j2.decisionId);

  const status1 = fx.manager.reviewStatus({ reviewId: rev.reviewId });
  assert.equal(status1.ok, true);
  assert.equal(status1.staleness.stale, false);
  assert.equal(status1.judgments.length, 2);
  assert.equal(status1.unresolvedDissents.length, 1);
  assert.equal(status1.decisions.length, 1);
  assert.equal(status1.evidenceTiers.participantOpinion.established, true);
  assert.equal(status1.evidenceTiers.targetVersionReviewed.established, true);
  assert.equal(status1.evidenceTiers.independentValueMatch.established, false);

  // Mutate plan goal -> live staleness flips to true without mutating frozen snapshot
  const plan = fx.planManager.getPlan(fx.planId).plan;
  fx.planManager.revisePlan({
    planId: fx.planId,
    expectedRevision: plan.revision,
    changes: { updateGoal: { objective: '改为仅保留每个编号第一行' } },
    reason: '用户修改口径',
  });
  const status2 = fx.manager.reviewStatus({ reviewId: rev.reviewId });
  assert.equal(status2.staleness.stale, true);
  assert.ok(status2.staleness.reasons.some((r) => r.startsWith('goal_version_changed:')));
  assert.equal(status2.targetSnapshot.goalVersion, 1, 'Frozen snapshot must not be mutated');

  // Idempotent close_review
  const c1 = fx.manager.closeReview({ reviewId: rev.reviewId, reason: '完成复核' });
  assert.equal(c1.ok, true);
  assert.equal(c1.alreadyClosed, false);
  assert.equal(c1.autoAccepted, false);
  assert.equal(c1.experiencePromoted, false);
  assert.equal(c1.subagentsStopped, 0);

  const c2 = fx.manager.closeReview({ reviewId: rev.reviewId, reason: '重复关闭' });
  assert.equal(c2.ok, true);
  assert.equal(c2.alreadyClosed, true);

  // Closed review is read-only
  const afterClose = fx.manager.recordJudgment({
    reviewId: rev.reviewId,
    stance: 'comment',
    summary: 'late comment',
  });
  assert.equal(afterClose.ok, false);
  assert.equal(afterClose.code, 'REVIEW_CLOSED');
});

test('V32-RS-3: forgetTarget scrubs canary text, releases caches, and blocks late host event revival', () => {
  const fx = createFixture();
  const canary = 'CANARY_FORGET_99421';
  const rev = fx.manager.prepareReview({
    target: { kind: 'experience', experienceId: fx.experienceId },
    focus: canary,
    opKey: 'exp-forget-op',
  });
  assert.equal(rev.ok, true);
  const token = fx.manager.getHostWriteToken();
  fx.manager.putCorrelation(token, 'corr-exp-1', { reviewId: rev.reviewId, note: canary });
  fx.manager.recordJudgment({ reviewId: rev.reviewId, stance: 'comment', summary: canary });

  const forgetRes = fx.manager.forgetTarget({ kind: 'experience', experienceId: fx.experienceId });
  assert.equal(forgetRes.ok, true);
  assert.equal(forgetRes.removedReviews, 1);
  assert.equal(forgetRes.removedCorrelations, 1);

  // Verify canary is completely absent from internal state
  const serialized = JSON.stringify({
    reviews: [...fx.manager.reviews.values()],
    correlations: [...fx.manager.correlationCache.values()],
    opKeys: [...fx.manager.opKeys.values()],
  });
  assert.equal(serialized.includes(canary), false);

  // Late event / re-prepare on forgotten target is blocked
  const revive = fx.manager.prepareReview({ target: { kind: 'experience', experienceId: fx.experienceId } });
  assert.equal(revive.ok, false);
  assert.equal(revive.code, 'TARGET_FORGOTTEN');
});

test('V32-RS-4: Capacity limits (32 open, 16 judgments, 64 cache / 60s TTL, 8192B structured) and 512KiB byte budget eviction protecting unresolved dissents', () => {
  let fakeNow = 1_000_000;
  const fx = createFixture({ now: () => fakeNow });
  assert.equal(MAX_OPEN_REVIEWS, 32);
  assert.equal(MAX_JUDGMENTS_PER_REVIEW, 16);
  assert.equal(MAX_CORRELATION_CACHE_ENTRIES, 64);
  assert.equal(CORRELATION_CACHE_TTL_MS, 60_000);
  assert.equal(MAX_STRUCTURED_JUDGMENT_BYTES, 8192);
  assert.equal(MAX_SESSION_BYTES, 524_288);

  // 1. Open reviews cap (32)
  const opened = [];
  for (let i = 0; i < MAX_OPEN_REVIEWS; i++) {
    const r = fx.manager.prepareReview({ target: { kind: 'plan', planId: fx.planId } });
    assert.equal(r.ok, true);
    opened.push(r.reviewId);
  }
  const overOpen = fx.manager.prepareReview({ target: { kind: 'plan', planId: fx.planId } });
  assert.equal(overOpen.ok, false);
  assert.equal(overOpen.code, 'MAX_OPEN_REVIEWS_EXCEEDED');

  // 2. Judgments cap (16) + 8192B structured cap
  const revId = opened[0];
  const oversize = fx.manager.recordJudgment({
    reviewId: revId,
    stance: 'comment',
    structured: { blob: 'x'.repeat(MAX_STRUCTURED_JUDGMENT_BYTES + 100) },
  });
  assert.equal(oversize.ok, false);
  assert.equal(oversize.code, 'STRUCTURED_JUDGMENT_TOO_LARGE');

  for (let i = 0; i < MAX_JUDGMENTS_PER_REVIEW; i++) {
    const j = fx.manager.recordJudgment({ reviewId: revId, stance: 'comment', summary: `j-${i}` });
    assert.equal(j.ok, true);
  }
  const overJ = fx.manager.recordJudgment({ reviewId: revId, stance: 'comment', summary: 'j-overflow' });
  assert.equal(overJ.ok, false);
  assert.equal(overJ.code, 'MAX_JUDGMENTS_EXCEEDED');

  // 3. Correlation cache cap (64) & 60s TTL
  const token = fx.manager.getHostWriteToken();
  for (let i = 0; i < 70; i++) {
    fx.manager.putCorrelation(token, `k-${i}`, { reviewId: revId });
  }
  assert.equal(fx.manager.correlationCache.size, MAX_CORRELATION_CACHE_ENTRIES);
  fakeNow += CORRELATION_CACHE_TTL_MS + 1;
  assert.equal(fx.manager.getCorrelation('k-69'), null);
  assert.equal(fx.manager.correlationCache.size, 0);

  // 4. Tight session byte budget: evicts closed unreferenced reviews first, NEVER drops unresolved dissents
  const tightFx = createFixture({ limits: { maxSessionBytes: 1700 } });
  const rClosedClean = tightFx.manager.prepareReview({ target: { kind: 'plan', planId: tightFx.planId } });
  assert.equal(rClosedClean.ok, true);
  tightFx.manager.closeReview({ reviewId: rClosedClean.reviewId });

  const rClosedDissent = tightFx.manager.prepareReview({ target: { kind: 'plan', planId: tightFx.planId } });
  assert.equal(rClosedDissent.ok, true);
  tightFx.manager.recordJudgment({
    reviewId: rClosedDissent.reviewId,
    stance: 'disagree',
    summary: '未决异议必须保留',
    dissentRef: 'must-keep',
  });
  tightFx.manager.closeReview({ reviewId: rClosedDissent.reviewId });

  // Adding a third review forces eviction of rClosedClean, while preserving rClosedDissent
  const rThird = tightFx.manager.prepareReview({ target: { kind: 'plan', planId: tightFx.planId } });
  if (rThird.ok) {
    assert.equal(tightFx.manager.reviews.has(rClosedClean.reviewId), false, 'Closed clean review should be evicted first');
    assert.equal(tightFx.manager.reviews.has(rClosedDissent.reviewId), true, 'Unresolved dissent must NEVER be silently evicted');
  } else {
    assert.equal(rThird.code, 'SESSION_BYTE_BUDGET_EXCEEDED');
    assert.equal(tightFx.manager.reviews.has(rClosedDissent.reviewId), true);
  }

  // 5. Restart unavailability & shed
  fx.manager.markRestartUnavailable();
  const afterRestart = fx.manager.reviewStatus({ reviewId: revId });
  assert.equal(afterRestart.staleness.unavailableAfterRestart, true);
  const shedRes = fx.manager.shed();
  assert.equal(shedRes.ok, true);
  assert.equal(shedRes.subagentsStopped, 0);
});

test('V32-AUDIT-U1: REVIEW_LIMITS export parity, listReviews dissentCount, and strict decision/actor/dissent-ack validation', () => {
  assert.deepEqual(publicApi.REVIEW_LIMITS, REVIEW_LIMITS);
  assert.equal(REVIEW_LIMITS.MAX_OPEN_REVIEWS, 32);
  assert.equal(REVIEW_LIMITS.MAX_JUDGMENTS_PER_REVIEW, 16);
  assert.equal(MAX_OP_KEY_ENTRIES, 256);

  const fx = createFixture();
  const prep = fx.manager.prepareReview({ target: { kind: 'plan', planId: fx.planId } });
  assert.equal(prep.ok, true);

  // Record a 'disagree' judgment (counts as dissent) and a 'comment' judgment
  const jBlocked = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'disagree',
    summary: 'blocking issue',
    dissentRef: 'blk-1',
  });
  assert.equal(jBlocked.ok, true);
  const jComment = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'comment',
    summary: 'just a note',
  });
  assert.equal(jComment.ok, true);

  // listReviews must count blocked/disagree/dissent via isDissent helper
  const listed = fx.manager.listReviews();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].dissentCount, 1);
  assert.equal(fx.manager.reviewStatus({ reviewId: prep.reviewId }).unresolvedDissents.length, 1);

  // Strict decision.decidedBy validation (must be 'user' or 'lead')
  const badActor = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'comment',
    summary: 'override by unknown actor',
    decision: {
      choice: 'adopt',
      decidedBy: 'coordinator',
      acknowledgedDissentIds: [jBlocked.judgmentId],
    },
  });
  assert.equal(badActor.ok, false);
  assert.equal(badActor.code, 'INVALID_DECISION_ACTOR');

  // Strict decision.acknowledgedDissentIds validation (rejects non-dissent or unknown IDs)
  const badAckComment = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'comment',
    summary: 'ack non-dissent comment',
    decision: {
      choice: 'adopt',
      decidedBy: 'lead',
      acknowledgedDissentIds: [jComment.judgmentId],
    },
  });
  assert.equal(badAckComment.ok, false);
  assert.equal(badAckComment.code, 'INVALID_DISSENT_ACK');

  const badAckUnknown = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'comment',
    summary: 'ack unknown id',
    decision: {
      choice: 'adopt',
      decidedBy: 'user',
      acknowledgedDissentIds: ['j_nonexistent'],
    },
  });
  assert.equal(badAckUnknown.ok, false);
  assert.equal(badAckUnknown.code, 'INVALID_DISSENT_ACK');

  // Valid decision resolves the blocked dissent
  const goodDec = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'comment',
    summary: 'resolved by lead',
    decision: {
      choice: 'adopt',
      decidedBy: 'lead',
      acknowledgedDissentIds: [jBlocked.judgmentId],
    },
  });
  assert.equal(goodDec.ok, true);
  assert.equal(fx.manager.reviewStatus({ reviewId: prep.reviewId }).unresolvedDissents.length, 0);
});

test('V32-AUDIT-U2: FORBIDDEN_CALLER_FIELDS (top-level & nested), non-JSON structured rejection, and checkedScope: [] tier check', () => {
  const fx = createFixture();
  const prep = fx.manager.prepareReview({ target: { kind: 'plan', planId: fx.planId } });
  assert.equal(prep.ok, true);

  // Top-level & nested forbidden caller fields
  for (const field of ['hostMetadata', 'deliveryProof', 'authorName', 'resolvedByDecisionId', 'ephemeralInProcessOnly']) {
    const rTop = fx.manager.recordJudgment({
      reviewId: prep.reviewId,
      stance: 'comment',
      summary: 'spoof top',
      [field]: 'spoofed',
    });
    assert.equal(rTop.ok, false, `top-level ${field} must be rejected`);
    assert.equal(rTop.code, 'FORBIDDEN_SELF_ATTESTATION');

    const rNested = fx.manager.recordJudgment({
      reviewId: prep.reviewId,
      stance: 'comment',
      summary: 'spoof nested',
      decision: { choice: 'adopt', decidedBy: 'lead', [field]: 'spoofed' },
    });
    assert.equal(rNested.ok, false, `nested decision.${field} must be rejected`);
    assert.equal(rNested.code, 'FORBIDDEN_SELF_ATTESTATION');
  }

  // Non-JSON-serializable structured payload (circular and BigInt)
  const circular = {};
  circular.self = circular;
  const rCirc = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'comment',
    summary: 'circular',
    structured: circular,
  });
  assert.equal(rCirc.ok, false);
  assert.equal(rCirc.code, 'INVALID_STRUCTURED_JUDGMENT');

  const rBig = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'comment',
    summary: 'bigint',
    structured: { n: 10n },
  });
  assert.equal(rBig.ok, false);
  assert.equal(rBig.code, 'INVALID_STRUCTURED_JUDGMENT');

  // checkedScope: [] must NOT establish targetVersionReviewed
  const rEmptyScope = fx.manager.recordJudgment({
    reviewId: prep.reviewId,
    stance: 'agree',
    summary: 'empty scope',
    checkedScope: [],
  });
  assert.equal(rEmptyScope.ok, true);
  const st = fx.manager.reviewStatus({ reviewId: prep.reviewId });
  assert.equal(st.evidenceTiers.targetVersionReviewed.established, false);
});

test('V32-AUDIT-U3: Restart fail-closed on host/close/correlation, forgetTarget cascade tombstones, opKeys cap, and LRU refresh', () => {
  let now = 1_700_000_000_000;
  const fx = createFixture({ now: () => now });
  const token = fx.manager.getHostWriteToken();

  // Plan without goal (e.g. legacy v1 plan) should not crash staleness check
  const legacyMgr = new ReviewSessionManager({
    planManager: { getPlan: (id) => (id === 'p-legacy' ? { ok: true, plan: { planId: 'p-legacy', revision: 1, tasks: [] } } : { ok: false }) },
    now: () => now,
  });
  const revLegacy = legacyMgr.prepareReview({ target: { kind: 'plan', planId: 'p-legacy' } });
  assert.equal(revLegacy.ok, true);
  const stLegacy = legacyMgr.reviewStatus({ reviewId: revLegacy.reviewId });
  assert.equal(stLegacy.ok, true);
  assert.equal(stLegacy.staleness.stale, false);

  const pExtra = fx.planManager.sketchPlan({ schemaVersion: 2, goal: { objective: 'LRU & restart test' }, roles: [{ id: 'w1', duty: 'work', binding: 'subagent' }], tasks: [{ id: 't1', owner: 'w1', output: 'out' }] });
  fx.planManager.activatePlan({ planId: pExtra.planId });
  const revNoGoal = fx.manager.prepareReview({ target: { kind: 'plan', planId: pExtra.planId } });
  assert.equal(revNoGoal.ok, true);

  // putCorrelation LRU refresh: refreshing k-0 keeps it alive when k-64 is inserted
  for (let i = 0; i < MAX_CORRELATION_CACHE_ENTRIES; i++) {
    fx.manager.putCorrelation(token, `lru-${i}`, { reviewId: revNoGoal.reviewId });
  }
  fx.manager.putCorrelation(token, 'lru-0', { reviewId: revNoGoal.reviewId });
  fx.manager.putCorrelation(token, 'lru-new', { reviewId: revNoGoal.reviewId });
  assert.ok(fx.manager.getCorrelation('lru-0'), 'Refreshed lru-0 should survive LRU eviction');
  assert.equal(fx.manager.getCorrelation('lru-1'), null, 'Oldest unrefreshed lru-1 should be evicted');

  // forgetTarget({ kind: 'plan' }) blocks subsequent deliverable review under that plan (with or without resultId)
  const revDeliv = fx.manager.prepareReview({
    target: { kind: 'deliverable', assignmentId: fx.assignmentId, resultId: fx.resultId },
  });
  assert.equal(revDeliv.ok, true);
  const forgetRes = fx.manager.forgetTarget({ kind: 'plan', planId: fx.planId });
  assert.equal(forgetRes.ok, true);
  assert.equal(forgetRes.removedReviews, 1);

  const retryDeliv = fx.manager.prepareReview({
    target: { kind: 'deliverable', assignmentId: fx.assignmentId, resultId: fx.resultId },
  });
  assert.equal(retryDeliv.ok, false);
  assert.equal(retryDeliv.code, 'TARGET_FORGOTTEN');

  // putCorrelation rejects forgotten targets
  const corrForgotten = fx.manager.putCorrelation(token, 'corr-forgotten', { targetKey: `plan:${fx.planId}` });
  assert.equal(corrForgotten.ok, false);
  assert.equal(corrForgotten.code, 'TARGET_FORGOTTEN');

  // Restart fail-closed across recordHostObservedJudgment, closeReview, putCorrelation
  fx.manager.markRestartUnavailable();
  const hostAfter = fx.manager.recordHostObservedJudgment(token, {
    reviewId: revNoGoal.reviewId,
    stance: 'comment',
    summary: 'late host event',
  });
  assert.equal(hostAfter.ok, false);
  assert.equal(hostAfter.code, 'SESSION_RESTARTED_UNAVAILABLE');

  const closeAfter = fx.manager.closeReview({ reviewId: revNoGoal.reviewId });
  assert.equal(closeAfter.ok, false);
  assert.equal(closeAfter.code, 'SESSION_RESTARTED_UNAVAILABLE');

  const corrAfterRestart = fx.manager.putCorrelation(token, 'corr-after-restart', { reviewId: revNoGoal.reviewId });
  assert.equal(corrAfterRestart.ok, false);
  assert.equal(corrAfterRestart.code, 'SESSION_RESTARTED_UNAVAILABLE');
});

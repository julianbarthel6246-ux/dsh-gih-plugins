/**
 * Pure, per-Agent in-memory ReviewSession state machine (GIH-DSH v3.2).
 *
 * Manages verifiable review lifecycles for deliverables, experiences, and plans.
 * Strictly zero host side effects: never spawns subagents, never sends messages,
 * never bypasses v3.1 deliverable verification or ExperienceStore gates.
 *
 * Evidence tiers (Section 4.3) are kept strictly distinct:
 *   1. participantOpinion   - host-bound author/run & bounded content
 *   2. targetVersionReviewed - actual delivered target+version, public reply & scope
 *   3. independentValueMatch - v3.1 verified independent computation / comparison
 */

import { createHash, randomBytes } from 'node:crypto';
import { canonicalize } from './canonicalize.js';
import { composeBriefJudgmentPrinciple } from './work-mode.js';

function fingerprintPayload(payload) {
  try {
    return createHash('sha256').update(JSON.stringify(canonicalize(payload)), 'utf8').digest('hex');
  } catch {
    return null;
  }
}

export const MAX_OPEN_REVIEWS = 32;
export const MAX_JUDGMENTS_PER_REVIEW = 16;
export const MAX_CORRELATION_CACHE_ENTRIES = 64;
export const CORRELATION_CACHE_TTL_MS = 60_000;
export const MAX_STRUCTURED_JUDGMENT_BYTES = 8192;
export const MAX_SESSION_BYTES = 524_288; // 512 KiB
export const MAX_OP_KEY_ENTRIES = 256;

export const REVIEW_LIMITS = Object.freeze({
  MAX_OPEN_REVIEWS,
  MAX_JUDGMENTS_PER_REVIEW,
  MAX_CORRELATION_CACHE_ENTRIES,
  CORRELATION_CACHE_TTL_MS,
  MAX_STRUCTURED_JUDGMENT_BYTES,
  MAX_SESSION_BYTES,
});

export const REVIEW_TARGET_KINDS = Object.freeze(['deliverable', 'experience', 'plan']);
export const REVIEW_STANCES = Object.freeze([
  'agree',
  'disagree',
  'refine',
  'uncertain',
  'abstain',
  'comment',
]);
export const INDEPENDENCE_MODES = Object.freeze([
  'blind_recompute',
  'informed_review',
  'fork_inherited_context',
  'unknown',
]);

const SAME_MODEL_STATES = new Set(['known_same', 'known_different', 'unknown']);
const SHARED_INPUT_STATES = new Set(['known_shared', 'known_independent', 'unknown']);
const SHARED_INTERMEDIATE_STATES = new Set(['known_shared', 'known_independent', 'disclosed', 'unknown']);
const VALID_DECISION_ACTORS = new Set(['user', 'lead']);

// Fields that callers are NEVER allowed to self-attest via model-facing record_judgment.
const FORBIDDEN_CALLER_FIELDS = new Set([
  'trust',
  'trusted',
  'hostConfirmed',
  'verified',
  'passed',
  'accepted',
  'authorSessionId',
  'authorRunId',
  'authorName',
  'runId',
  'childSessionId',
  'senderSessionId',
  'messageId',
  'permissions',
  'autoApprove',
  'hostMetadata',
  'deliveryProof',
  'resolvedByDecisionId',
  'ephemeralInProcessOnly',
]);

function makeReviewId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

function byteLengthOf(value) {
  return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
}

function isDissent(judgment) {
  return judgment.stance === 'disagree' || Boolean(judgment.dissentRef);
}

function isUnresolvedDissent(judgment) {
  return isDissent(judgment) && !judgment.resolvedByDecisionId;
}

function findForbiddenCallerField(obj) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_CALLER_FIELDS.has(key) && obj[key] !== undefined) {
      return key;
    }
  }
  return null;
}

function failReview(code, error, extra = {}) {
  return {
    ok: false,
    code,
    error,
    ...extra,
  };
}

function normalizeDisclosure(src = {}) {
  return {
    mode: INDEPENDENCE_MODES.includes(src.mode) ? src.mode : 'unknown',
    sameModel: SAME_MODEL_STATES.has(src.sameModel) ? src.sameModel : 'unknown',
    sharedInputs: SHARED_INPUT_STATES.has(src.sharedInputs) ? src.sharedInputs : 'unknown',
    sharedIntermediate: SHARED_INTERMEDIATE_STATES.has(src.sharedIntermediate) ? src.sharedIntermediate : 'unknown',
  };
}

function targetKeyOf(target) {
  if (!target || typeof target !== 'object') return null;
  if (target.kind === 'deliverable' && target.assignmentId && target.resultId) {
    return `deliverable:${target.assignmentId}:${target.resultId}`;
  }
  if (target.kind === 'experience' && target.experienceId) {
    return `experience:${target.experienceId}`;
  }
  if (target.kind === 'plan' && target.planId) {
    return `plan:${target.planId}`;
  }
  return null;
}

export class ReviewSessionManager {
  constructor({
    planManager = null,
    collaboration = null,
    experienceStore = null,
    maxOpenReviews = MAX_OPEN_REVIEWS,
    maxJudgmentsPerReview = MAX_JUDGMENTS_PER_REVIEW,
    maxCorrelationCacheEntries = MAX_CORRELATION_CACHE_ENTRIES,
    correlationCacheTtlMs = CORRELATION_CACHE_TTL_MS,
    maxStructuredJudgmentBytes = MAX_STRUCTURED_JUDGMENT_BYTES,
    maxSessionBytes = MAX_SESSION_BYTES,
    now = () => Date.now(),
  } = {}) {
    this.planManager = planManager;
    this.collaboration = collaboration;
    this.experienceStore = experienceStore;

    this.limits = Object.freeze({
      maxOpenReviews,
      maxJudgmentsPerReview,
      maxCorrelationCacheEntries,
      correlationCacheTtlMs,
      maxStructuredJudgmentBytes,
      maxSessionBytes,
    });
    this._now = now;

    // Unexported per-instance capability token so ONLY trusted host adapters can call host-observed writers.
    this._hostToken = Symbol('gih.review.hostToken');

    this.reviews = new Map(); // reviewId -> review record
    this.correlationCache = new Map(); // cacheKey -> { reviewId, ...meta, expiresAt }
    this.opKeys = new Map(); // `${action}:${opKey}` -> cached response
    this.forgottenTargets = new Set(); // tombstones blocking late event revival
    this.restartedUnavailable = false;
  }

  /**
   * Internal accessor used by the trusted host bridge (never exposed to model tools).
   */
  getHostWriteToken() {
    return this._hostToken;
  }

  _pruneCorrelationCache() {
    const now = this._now();
    for (const [k, entry] of this.correlationCache.entries()) {
      if (entry.expiresAt <= now) {
        this.correlationCache.delete(k);
      }
    }
    while (this.correlationCache.size > this.limits.maxCorrelationCacheEntries) {
      this.correlationCache.delete(this.correlationCache.keys().next().value);
    }
  }

  _recordOpKey(cacheKey, fingerprint, response) {
    this.opKeys.delete(cacheKey);
    this.opKeys.set(cacheKey, {
      fingerprint,
      reviewId: response?.reviewId ?? null,
      response: structuredClone(response),
    });
    while (this.opKeys.size > MAX_OP_KEY_ENTRIES) {
      this.opKeys.delete(this.opKeys.keys().next().value);
    }
  }

  _checkOpKey(cacheKey, fingerprint, opKey) {
    if (!this.opKeys.has(cacheKey)) return null;
    const cached = this.opKeys.get(cacheKey);
    if (cached.fingerprint !== null && fingerprint !== null && cached.fingerprint === fingerprint) {
      return { ...structuredClone(cached.response), idempotentReplay: true };
    }
    return failReview(
      'OP_KEY_CONFLICT',
      `opKey '${opKey}' was already used with a different payload. Use a new opKey (and optional replyTo) to append a revised entry.`,
      {
        opKey,
        existingReviewId: cached.response?.reviewId ?? null,
        existingJudgmentId: cached.response?.judgmentId ?? null,
        hint: 'Use a new opKey and optional replyTo to record a revised judgment.',
      }
    );
  }

  _estimateSessionBytes() {
    let total = 0;
    for (const rev of this.reviews.values()) {
      total += byteLengthOf(rev);
    }
    for (const entry of this.correlationCache.values()) {
      total += byteLengthOf(entry);
    }
    for (const cached of this.opKeys.values()) {
      total += byteLengthOf(cached);
    }
    return total;
  }

  _hasUnresolvedDissents(review) {
    return review.judgments.some(isUnresolvedDissent);
  }

  /**
   * Enforce MAX_SESSION_BYTES by evicting closed reviews with zero unresolved dissents first.
   * Never silently drops open reviews or unresolved dissents.
   */
  _ensureByteBudget(incomingBytes) {
    this._pruneCorrelationCache();
    let current = this._estimateSessionBytes();
    if (current + incomingBytes <= this.limits.maxSessionBytes) {
      return { ok: true, evicted: [] };
    }

    const evicted = [];
    const candidates = [...this.reviews.values()]
      .filter((r) => r.state === 'closed' && !this._hasUnresolvedDissents(r))
      .sort((a, b) => a.closedAtMs - b.closedAtMs);

    for (const candidate of candidates) {
      if (current + incomingBytes <= this.limits.maxSessionBytes) break;
      let freed = byteLengthOf(candidate);
      this.reviews.delete(candidate.reviewId);
      for (const [k, cached] of this.opKeys.entries()) {
        if (cached?.reviewId === candidate.reviewId) {
          freed += byteLengthOf(cached);
          this.opKeys.delete(k);
        }
      }
      evicted.push(candidate.reviewId);
      current = Math.max(0, current - freed);
    }

    if (current + incomingBytes > this.limits.maxSessionBytes) {
      return failReview(
        'SESSION_BYTE_BUDGET_EXCEEDED',
        `Review session byte budget (${this.limits.maxSessionBytes} bytes) exceeded; close resolved reviews before adding more.`,
        {
          currentBytes: current,
          incomingBytes,
          maxSessionBytes: this.limits.maxSessionBytes,
          evicted,
        }
      );
    }

    return { ok: true, evicted };
  }

  _countOpenReviews() {
    let count = 0;
    for (const rev of this.reviews.values()) {
      if (rev.state === 'open') count += 1;
    }
    return count;
  }

  _getPlanRecord(planId) {
    const rec = this.planManager?.getPlan(planId) ?? null;
    if (!rec) return null;
    if (rec.plan && typeof rec.plan === 'object') {
      return { plan: rec.plan, state: rec.state ?? rec.plan.state ?? 'draft' };
    }
    return { plan: rec, state: rec.state ?? 'draft' };
  }

  _resolveTarget(target) {
    if (!target || typeof target !== 'object') {
      return failReview(
        'INVALID_REVIEW_TARGET',
        'Review target must be an object with kind deliverable, experience, or plan. Free-text self-checks can be done directly in conversation.'
      );
    }
    const { kind } = target;
    if (!REVIEW_TARGET_KINDS.includes(kind)) {
      return failReview(
        'INVALID_REVIEW_TARGET',
        `Unsupported target kind '${String(kind)}'. Expected one of: ${REVIEW_TARGET_KINDS.join(', ')}.`
      );
    }

    const tKey = targetKeyOf(target);
    if (!tKey) {
      return failReview(
        'INVALID_REVIEW_TARGET',
        `Target '${kind}' is missing required identifiers (deliverable: assignmentId+resultId, experience: experienceId, plan: planId).`
      );
    }
    if (this.forgottenTargets.has(tKey)) {
      return failReview('TARGET_FORGOTTEN', `Target '${tKey}' was forgotten and cannot be reviewed.`);
    }

    if (kind === 'deliverable') {
      if (!this.collaboration) {
        return failReview('TARGET_STORE_UNAVAILABLE', 'Collaboration store is not attached.');
      }
      if (this.forgottenTargets.has(`deliverable:${target.assignmentId}:*`)) {
        return failReview('TARGET_FORGOTTEN', `Deliverables for assignment '${target.assignmentId}' were forgotten.`);
      }
      const asgn = this.collaboration.assignments.get(target.assignmentId);
      if (!asgn) {
        return failReview('TARGET_NOT_FOUND', `Assignment '${target.assignmentId}' not found.`);
      }
      if (asgn.planId && this.forgottenTargets.has(`plan:${asgn.planId}`)) {
        return failReview('TARGET_FORGOTTEN', `Parent plan '${asgn.planId}' was forgotten and its deliverables cannot be reviewed.`);
      }
      const activeDeliv = (asgn.deliverables ?? []).find((d) => d.resultId === target.resultId);
      const staleDeliv = (asgn.staleResults ?? []).find((d) => d.resultId === target.resultId);
      const deliv = activeDeliv ?? staleDeliv;
      if (!deliv) {
        return failReview(
          'TARGET_NOT_FOUND',
          `Result '${target.resultId}' not found in assignment '${target.assignmentId}'.`
        );
      }
      const plan = this._getPlanRecord(asgn.planId)?.plan ?? null;
      const task = plan?.tasks?.find((t) => t.id === asgn.taskId) ?? null;
      return {
        ok: true,
        targetKey: tKey,
        snapshot: Object.freeze({
          kind: 'deliverable',
          assignmentId: asgn.assignmentId,
          resultId: deliv.resultId,
          planId: asgn.planId,
          planRevision: asgn.planRevision,
          goalVersion: asgn.goalVersion,
          taskId: asgn.taskId,
          taskRevision: asgn.taskRevision ?? task?.taskRevision ?? 1,
          roleId: asgn.roleId,
          inputRef: deliv.inputRef ?? null,
          producerSessionId: deliv.producerChildSessionId ?? asgn.childSessionId ?? null,
          producerRunId: deliv.producerRunId ?? null,
          summary: deliv.summary ?? null,
          isActiveAtSnapshot: Boolean(activeDeliv),
        }),
      };
    }

    if (kind === 'experience') {
      if (!this.experienceStore) {
        return failReview('TARGET_STORE_UNAVAILABLE', 'ExperienceStore is not attached.');
      }
      const exp = this.experienceStore.experiences.get(target.experienceId);
      if (!exp || exp.status === 'forgotten') {
        return failReview('TARGET_NOT_FOUND', `Experience '${target.experienceId}' not found or forgotten.`);
      }
      const expectedRev = target.revision ?? exp.revision ?? 1;
      if (target.revision != null && Number(target.revision) !== Number(exp.revision ?? 1)) {
        return failReview(
          'REVISION_MISMATCH',
          `Experience '${target.experienceId}' is at revision ${exp.revision ?? 1}, not ${target.revision}.`,
          { currentRevision: exp.revision ?? 1 }
        );
      }
      return {
        ok: true,
        targetKey: tKey,
        snapshot: Object.freeze({
          kind: 'experience',
          experienceId: exp.id ?? exp.experience_id,
          revision: expectedRev,
          status: exp.status,
          capabilityId: exp.capability ?? exp.capabilityId ?? null,
          contractVersion: exp.contract_version ?? exp.contractVersion ?? exp.contract_hash ?? null,
          claim: exp.claim ?? '',
          claimSpec: exp.claimSpec ? structuredClone(exp.claimSpec) : null,
          applicability: exp.applicabilityFlags ? structuredClone(exp.applicabilityFlags) : (exp.applicability ? structuredClone(exp.applicability) : null),
        }),
      };
    }

    // kind === 'plan'
    if (!this.planManager) {
      return failReview('TARGET_STORE_UNAVAILABLE', 'OrganizationPlanManager is not attached.');
    }
    const planRec = this._getPlanRecord(target.planId);
    if (!planRec) {
      return failReview('TARGET_NOT_FOUND', `Plan '${target.planId}' not found.`);
    }
    const { plan, state } = planRec;
    if (target.revision != null && Number(target.revision) !== Number(plan.revision)) {
      return failReview(
        'REVISION_MISMATCH',
        `Plan '${target.planId}' is at revision ${plan.revision}, not ${target.revision}.`,
        { currentRevision: plan.revision }
      );
    }
    const planSnapBase = {
      kind: 'plan',
      planId: plan.planId,
      revision: plan.revision,
      goalVersion: plan.goal?.version ?? 1,
      state,
      objective: plan.goal?.objective ?? '',
      constraints: [...(plan.goal?.constraints ?? [])],
      acceptance: [...(plan.goal?.acceptance ?? [])],
      roleIds: (plan.roles ?? []).map((r) => r.id),
      taskIds: (plan.tasks ?? []).map((t) => t.id),
    };
    const planContentHash = fingerprintPayload(planSnapBase);
    return {
      ok: true,
      targetKey: tKey,
      snapshot: Object.freeze({
        ...planSnapBase,
        contentHash: planContentHash,
      }),
    };
  }

  /**
   * Compute live staleness against current store state without mutating frozen snapshots.
   */
  _computeStaleness(review) {
    const snap = review.targetSnapshot;
    const reasons = [];

    if (this.restartedUnavailable) {
      return {
        stale: true,
        unavailableAfterRestart: true,
        reasons: ['in_process_review_unavailable_after_restart'],
      };
    }

    if (this.forgottenTargets.has(review.targetKey)) {
      return { stale: true, reasons: ['target_forgotten'] };
    }

    if (snap.kind === 'deliverable') {
      const asgn = this.collaboration?.assignments?.get(snap.assignmentId) ?? null;
      if (!asgn) {
        reasons.push('assignment_missing');
      } else {
        const stillActive = (asgn.deliverables ?? []).some((d) => d.resultId === snap.resultId);
        if (!stillActive) reasons.push('result_no_longer_active');
        const plan = this._getPlanRecord(asgn.planId)?.plan ?? null;
        if (plan) {
          const curGoalVersion = plan.goal?.version ?? 1;
          if (curGoalVersion !== snap.goalVersion) {
            reasons.push(`goal_version_changed:${snap.goalVersion}->${curGoalVersion}`);
          }
          const task = (plan.tasks ?? []).find((t) => t.id === snap.taskId);
          if (!task) {
            reasons.push('task_removed');
          } else {
            const curTaskRevision = task.taskRevision ?? 1;
            if (curTaskRevision !== snap.taskRevision) {
              reasons.push(`task_revision_changed:${snap.taskRevision}->${curTaskRevision}`);
            }
            if (task.owner !== snap.roleId) {
              reasons.push(`task_reassigned:${snap.roleId}->${task.owner}`);
            }
          }
        }
      }
    } else if (snap.kind === 'experience') {
      const exp = this.experienceStore?.experiences?.get(snap.experienceId) ?? null;
      if (!exp || exp.status === 'forgotten') {
        reasons.push('experience_missing_or_forgotten');
      } else {
        if (Number(exp.revision ?? 1) !== Number(snap.revision)) {
          reasons.push(`experience_revision_changed:${snap.revision}->${exp.revision ?? 1}`);
        }
        if (exp.status !== snap.status) {
          reasons.push(`experience_status_changed:${snap.status}->${exp.status}`);
        }
      }
    } else if (snap.kind === 'plan') {
      const planRec = this._getPlanRecord(snap.planId);
      if (!planRec) {
        reasons.push('plan_missing');
      } else {
        const { plan, state } = planRec;
        if (Number(plan.revision) !== Number(snap.revision)) {
          reasons.push(`plan_revision_changed:${snap.revision}->${plan.revision}`);
        }
        const curGoalVersion = plan.goal?.version ?? 1;
        if (curGoalVersion !== snap.goalVersion) {
          reasons.push(`goal_version_changed:${snap.goalVersion}->${curGoalVersion}`);
        }
        if (state === 'closed' && snap.state !== 'closed') {
          reasons.push('plan_closed');
        }
      }
    }

    return { stale: reasons.length > 0, reasons };
  }

  _resolveLiveDeliveryProof(judgment, review) {
    const base = judgment.deliveryProof ? structuredClone(judgment.deliveryProof) : null;
    if (judgment.sourceType !== 'host_observed_peer' || !this.collaboration || !judgment.hostMetadata?.authorSessionId) {
      return base;
    }
    const meta = judgment.hostMetadata;
    const sentIds = Array.isArray(meta.sentMessageIds) ? meta.sentMessageIds : [];
    const live =
      sentIds.length > 0
        ? this.collaboration.getPeerDeliveryProof({
            senderSessionId: meta.authorSessionId,
            messageIds: sentIds,
            reviewId: review.reviewId,
          })
        : this.collaboration.getPeerDeliveryProof({
            senderSessionId: meta.authorSessionId,
            senderRunId: meta.runId ?? null,
            reviewId: review.reviewId,
          });
    if (!base && live.matchedCount === 0) return null;
    const replied = live.matchedCount > 0 ? Boolean(live.recipientReplied) : Boolean(base?.recipientReplied);
    return {
      sendSucceeded: Boolean(base?.sendSucceeded || live.sendSucceeded),
      recipientObserved: Boolean(base?.recipientObserved || live.recipientObserved),
      recipientFollowUpRunId: live.recipientFollowUpRunId ?? base?.recipientFollowUpRunId ?? null,
      recipientReplyStatus: live.matchedCount > 0 ? (live.recipientReplyStatus ?? 'no_reply') : (base?.recipientReplyStatus ?? (replied ? 'replied' : 'no_reply')),
      recipientReplied: replied,
      replyRunId: replied ? (live.replyRunId ?? base?.replyRunId ?? null) : null,
    };
  }

  _computeEvidenceTiers(review) {
    const hostPeerJudgments = review.judgments.filter((j) => j.sourceType === 'host_observed_peer');
    const participantOpinion = hostPeerJudgments.length > 0;
    const reviewScopeSet = new Set(review.scope ?? []);

    // Tier 2 (targetVersionReviewed): strictly requires host-observed delivery of THIS target/review
    // TO the reviewer (never inferred from outgoing messages sent by the reviewer in another review)
    // AND a non-empty checkedScope relevant to the review scope.
    let reviewerInvited = false;
    let targetDeliveredToReviewer = false;
    const selfReportedScopes = [];
    const hostDeliveredFields = new Set();
    const hostDeliveredScopes = new Set();
    const machineVerifiedScope = new Set();
    let targetVersionReviewed = false;
    for (const j of hostPeerJudgments) {
      const scope = Array.isArray(j.checkedScope) ? j.checkedScope : [];
      if (scope.length > 0) selfReportedScopes.push(...scope);
      if (j.hostMetadata?.targetInvited) reviewerInvited = true;
      const liveInfo = this.collaboration?.inspectTargetDeliveryToSession
        ? this.collaboration.inspectTargetDeliveryToSession({
            sessionId: j.hostMetadata?.authorSessionId ?? null,
            reviewId: review.reviewId,
            targetKey: review.targetKey,
            targetKind: review.targetSnapshot?.kind ?? null,
            targetResultId: review.targetSnapshot?.resultId ?? null,
            targetContentHash: review.targetSnapshot?.contentHash ?? null,
            targetPlanObjective: review.targetSnapshot?.objective ?? null,
            targetPlanAcceptance: review.targetSnapshot?.acceptance ?? null,
            targetPlanConstraints: review.targetSnapshot?.constraints ?? null,
            reviewScope: review.scope ?? null,
            targetDeliverableSummary: review.targetSnapshot?.summary ?? null,
            targetStructuredOutput: review.targetSnapshot?.structuredOutput ?? null,
            targetExperienceText: review.targetSnapshot?.interpretationDescription ?? review.targetSnapshot?.observedResultDescription ?? null,
          })
        : null;
      if (liveInfo?.invited) reviewerInvited = true;
      for (const f of liveInfo?.deliveredFields ?? []) hostDeliveredFields.add(f);
      for (const s of liveInfo?.deliveredScopes ?? []) hostDeliveredScopes.add(s);
      // Intersect within one reviewer, before aggregating the review.
      const received = new Set([
        ...(liveInfo?.deliveredScopes ?? []),
        ...(j.hostMetadata?.targetDeliveredScopes ?? []),
      ]);
      for (const item of received) hostDeliveredScopes.add(item);
      if (!j.hostMetadata?.targetDeliveryObserved && !liveInfo?.targetVersionDelivered) continue;
      reviewerInvited = true;
      targetDeliveredToReviewer = true;
      for (const item of scope) {
        if (reviewScopeSet.size > 0 && !reviewScopeSet.has(item)) continue;
        if (!received.has(item)) continue;
        machineVerifiedScope.add(item);
        targetVersionReviewed = true;
      }
    }

    // Tier 3 (independentValueMatch): shared single-source-of-truth live validity query with acceptance
    let independentValueMatch = false;
    let verificationId = null;
    let coveredFields = [];
    let uncoveredFields = [];
    let coverageScope = null;
    let inputIdentity = null;
    let invalidatedReason = null;
    if (review.targetSnapshot.kind === 'deliverable' && this.collaboration?.getValidVerificationForDeliverable) {
      const planRec = review.targetSnapshot.planId ? this.planManager?.getPlan(review.targetSnapshot.planId) : null;
      const check = this.collaboration.getValidVerificationForDeliverable({
        assignmentId: review.targetSnapshot.assignmentId,
        resultId: review.targetSnapshot.resultId,
        plan: planRec?.plan ?? null,
        expectedContentHash: review.targetSnapshot.contentHash ?? null,
      });
      if (check.valid) {
        const coversReviewScope =
          check.coverageScope === 'full' ||
          (Array.isArray(review.scope) &&
            review.scope.length > 0 &&
            review.scope.every((f) => (check.coveredFields ?? []).includes(f)));
        independentValueMatch = coversReviewScope;
        verificationId = check.verificationId;
        coveredFields = check.coveredFields ?? [];
        uncoveredFields = check.uncoveredFields ?? [];
        coverageScope = check.coverageScope ?? null;
        inputIdentity = check.inputIdentity ?? null;
        if (!coversReviewScope) {
          invalidatedReason = 'partial_coverage_does_not_cover_review_scope';
        }
      } else {
        invalidatedReason = check.reason ?? null;
      }
    }

    return {
      participantOpinion: {
        established: participantOpinion,
        hostObservedCount: hostPeerJudgments.length,
        doesNotImply: ['target_version_read', 'opinion_correct'],
      },
      targetVersionReviewed: {
        established: targetVersionReviewed,
        invited: reviewerInvited,
        targetVersionDelivered: targetDeliveredToReviewer,
        targetDeliveredToReviewer,
        hostDeliveredFields: [...hostDeliveredFields],
        hostDeliveredScopes: [...hostDeliveredScopes],
        selfReportedScopes: [...new Set(selfReportedScopes)],
        machineVerifiedScope: [...new Set([...coveredFields, ...machineVerifiedScope])],
        doesNotImply: ['all_fields_checked', 'blind_independence'],
      },
      independentValueMatch: {
        established: independentValueMatch,
        verificationId,
        coveredFields,
        uncoveredFields,
        coverageScope,
        inputIdentity,
        ...(invalidatedReason ? { invalidatedReason } : {}),
        doesNotImply: ['unchecked_fields_match', 'no_common_error'],
      },
    };
  }

  /**
   * Prepare a review snapshot & editable brief. Never spawns subagents or mutates targets.
   */
  prepareReview({
    target,
    scope = [],
    focus = '',
    independenceDisclosure = {},
    hostCapabilities = null,
    includeJudgmentPrinciple = true,
    channelAlreadyHasPrinciple = false,
    promptsDisabled = false,
    externalBackend = false,
    opKey = null,
  } = {}) {
    if (this.restartedUnavailable) {
      return failReview(
        'SESSION_RESTARTED_UNAVAILABLE',
        'In-process review session was invalidated by restart; start a fresh review.'
      );
    }

    const prepFingerprint = opKey
      ? fingerprintPayload({ target, scope, focus, independenceDisclosure, externalBackend })
      : null;
    if (opKey) {
      const replayOrConflict = this._checkOpKey(`prepare_review:${opKey}`, prepFingerprint, opKey);
      if (replayOrConflict) return replayOrConflict;
    }

    if (this._countOpenReviews() >= this.limits.maxOpenReviews) {
      return failReview(
        'MAX_OPEN_REVIEWS_EXCEEDED',
        `Open review limit (${this.limits.maxOpenReviews}) reached; close finished reviews first.`,
        { maxOpenReviews: this.limits.maxOpenReviews }
      );
    }

    const resolved = this._resolveTarget(target);
    if (!resolved.ok) return resolved;

    const disclosure = normalizeDisclosure(independenceDisclosure);
    const scopeList = Array.isArray(scope)
      ? scope.map((s) => String(s).trim()).filter(Boolean)
      : scope
        ? [String(scope).trim()].filter(Boolean)
        : [];

    const limitations = [];
    if (disclosure.mode === 'fork_inherited_context') {
      limitations.push('subagent_fork 可能继承父会话上下文，不能据此声称盲审独立。');
    } else if (disclosure.mode === 'blind_recompute' && disclosure.sharedIntermediate !== 'known_independent') {
      limitations.push('未核实是否共享中间结果或初稿前，不可仅凭不同 sessionId 推断盲审独立。');
    }
    if (hostCapabilities && hostCapabilities.canSpawnSubagent === false) {
      limitations.push('当前宿主不支持子代理委托；仅可使用主会话自查或记录独立意见。');
    }
    if (hostCapabilities && hostCapabilities.sessionQueryAvailable === false) {
      limitations.push('当前宿主缺少 sessionQuery 服务；向空闲子会话续聊可能失败，但不影响单次委托。');
    }
    const isExternalUnconfirmed =
      externalBackend === true ||
      hostCapabilities?.externalBackend === true ||
      hostCapabilities?.promptVisibilityConfirmed === false;
    const guidanceVisibility = promptsDisabled
      ? 'disabled_by_config'
      : isExternalUnconfirmed
        ? 'unconfirmed'
        : 'host_channel_attached';
    if (guidanceVisibility === 'unconfirmed') {
      limitations.push('外部后端或非 DSH 子代理的提示词可见性无法由插件侧确认，不可声称对方必然看到独立判断引导。');
    }

    const reviewId = makeReviewId('rev');
    const nowMs = this._now();
    const record = {
      reviewId,
      state: 'open',
      revision: 1,
      targetKey: resolved.targetKey,
      targetSnapshot: resolved.snapshot,
      scope: scopeList,
      focus: typeof focus === 'string' ? focus.slice(0, 1024) : '',
      independenceDisclosure: disclosure,
      guidanceVisibility,
      limitations,
      judgments: [],
      decisions: [],
      createdAt: new Date(nowMs).toISOString(),
      createdAtMs: nowMs,
      closedAt: null,
      closedAtMs: null,
      closeReason: null,
      ephemeralInProcessOnly: true,
    };

    const budgetCheck = this._ensureByteBudget(byteLengthOf(record));
    if (!budgetCheck.ok) return budgetCheck;

    this.reviews.set(reviewId, record);

    const principle = composeBriefJudgmentPrinciple({
      includeJudgmentPrinciple,
      alreadyInjectedInChannel: channelAlreadyHasPrinciple,
      promptsDisabled,
    });

    const response = {
      ok: true,
      reviewId,
      state: 'open',
      revision: 1,
      executed: false,
      agentsStarted: 0,
      targetSnapshot: structuredClone(resolved.snapshot),
      scope: [...scopeList],
      independenceDisclosure: structuredClone(disclosure),
      guidanceVisibility,
      capabilities: hostCapabilities ? structuredClone(hostCapabilities) : null,
      limitations: [...limitations],
      brief: {
        reviewId,
        targetKind: resolved.snapshot.kind,
        scope: [...scopeList],
        focus: record.focus,
        ...(principle ? { judgmentPrinciple: principle } : {}),
      },
      ephemeralInProcessOnly: true,
    };

    if (opKey) {
      this._recordOpKey(`prepare_review:${opKey}`, prepFingerprint, response);
    }
    return response;
  }

  /**
   * Model-facing judgment recording (`org_manage` action `record_judgment`).
   * Strictly records self_judgment or parent_relay; rejects any attempt to self-attest
   * host author identity, runId, permissions, or approval flags.
   */
  recordJudgment({
    reviewId,
    sourceType = 'self_judgment',
    stance = 'comment',
    summary = '',
    reasoning = '',
    evidenceRefs = [],
    checkedScope = null,
    replyTo = null,
    dissentRef = null,
    suggestedAction = null,
    decision = null,
    structured = null,
    opKey = null,
    ...rest
  } = {}) {
    if (this.restartedUnavailable) {
      return failReview(
        'SESSION_RESTARTED_UNAVAILABLE',
        'In-process review session was invalidated by restart.'
      );
    }

    const forbiddenTop = findForbiddenCallerField(rest);
    if (forbiddenTop) {
      return failReview(
        'FORBIDDEN_SELF_ATTESTATION',
        `Caller cannot self-attest '${forbiddenTop}'. Host identity, permissions, and verification pass flags come only from verified host events.`
      );
    }
    const forbiddenDecision = findForbiddenCallerField(decision);
    if (forbiddenDecision) {
      return failReview(
        'FORBIDDEN_SELF_ATTESTATION',
        `Caller cannot self-attest '${forbiddenDecision}' inside decision.`
      );
    }

    if (sourceType !== 'self_judgment' && sourceType !== 'parent_relay') {
      return failReview(
        'INVALID_SOURCE_TYPE',
        `Caller record_judgment only accepts sourceType 'self_judgment' or 'parent_relay' (got '${String(sourceType)}'). Host peer judgments are recorded via host observation.`
      );
    }

    return this._appendJudgment({
      reviewId,
      sourceType,
      stance,
      summary,
      reasoning,
      evidenceRefs,
      checkedScope,
      replyTo,
      dissentRef,
      suggestedAction,
      decision,
      structured,
      hostMetadata: null,
      opKey,
    });
  }

  /**
   * Trusted host-adapter-only writer for peer opinions observed from real DSH events.
   * Requires the per-instance private Symbol token.
   */
  recordHostObservedJudgment(
    token,
    {
      reviewId,
      stance = 'comment',
      summary = '',
      reasoning = '',
      evidenceRefs = [],
      checkedScope = null,
      replyTo = null,
      dissentRef = null,
      suggestedAction = null,
      structured = null,
      hostMetadata = {},
      opKey = null,
    } = {}
  ) {
    if (token !== this._hostToken) {
      return failReview('UNAUTHORIZED_HOST_WRITE', 'Host-observed judgment write requires a trusted host token.');
    }
    if (this.restartedUnavailable) {
      return failReview('SESSION_RESTARTED_UNAVAILABLE', 'In-process review session was invalidated by restart.');
    }
    if (!hostMetadata?.authorSessionId || !hostMetadata?.runId) {
      return failReview(
        'MISSING_HOST_IDENTITY',
        'Host-observed peer judgment requires verified authorSessionId and runId.'
      );
    }

    return this._appendJudgment({
      reviewId,
      sourceType: 'host_observed_peer',
      stance,
      summary,
      reasoning,
      evidenceRefs,
      checkedScope,
      replyTo,
      dissentRef,
      suggestedAction,
      decision: null,
      structured,
      hostMetadata: {
        authorSessionId: String(hostMetadata.authorSessionId),
        authorName: hostMetadata.authorName ? String(hostMetadata.authorName) : null,
        runId: String(hostMetadata.runId),
        messageId: hostMetadata.messageId ? String(hostMetadata.messageId) : null,
        sentMessageIds: Array.isArray(hostMetadata.sentMessageIds) ? hostMetadata.sentMessageIds.map(String) : [],
        targetDeliveryObserved: Boolean(hostMetadata.targetDeliveryObserved),
        targetDeliveredScopes: Array.isArray(hostMetadata.targetDeliveredScopes)
          ? hostMetadata.targetDeliveredScopes.filter((item) => typeof item === 'string') : [],
        deliveryProof: hostMetadata.deliveryProof ?? null,
      },
      opKey,
    });
  }

  _appendJudgment({
    reviewId,
    sourceType,
    stance,
    summary,
    reasoning,
    evidenceRefs,
    checkedScope,
    replyTo,
    dissentRef,
    suggestedAction,
    decision,
    structured,
    hostMetadata,
    opKey,
  }) {
    const jdgFingerprint = opKey
      ? fingerprintPayload({
          reviewId,
          sourceType,
          stance,
          summary,
          reasoning,
          evidenceRefs,
          checkedScope,
          replyTo,
          dissentRef,
          suggestedAction,
          decision,
          structured,
        })
      : null;
    if (opKey) {
      const replayOrConflict = this._checkOpKey(`record_judgment:${reviewId}:${opKey}`, jdgFingerprint, opKey);
      if (replayOrConflict) return replayOrConflict;
    }

    const review = this.reviews.get(reviewId);
    if (!review) {
      return failReview('REVIEW_NOT_FOUND', `Review '${reviewId}' not found.`);
    }
    if (review.state !== 'open') {
      return failReview('REVIEW_CLOSED', `Review '${reviewId}' is closed and read-only.`);
    }
    if (!REVIEW_STANCES.includes(stance)) {
      return failReview(
        'INVALID_STANCE',
        `Invalid stance '${String(stance)}'. Expected one of: ${REVIEW_STANCES.join(', ')}.`
      );
    }
    if (review.judgments.length >= this.limits.maxJudgmentsPerReview) {
      return failReview(
        'MAX_JUDGMENTS_EXCEEDED',
        `Review '${reviewId}' reached the maximum of ${this.limits.maxJudgmentsPerReview} judgments.`,
        { maxJudgmentsPerReview: this.limits.maxJudgmentsPerReview }
      );
    }
    if (replyTo != null) {
      const exists = review.judgments.some((j) => j.judgmentId === replyTo);
      if (!exists) {
        return failReview('INVALID_REPLY_TO', `replyTo judgment '${replyTo}' not found in review '${reviewId}'.`);
      }
    }
    if (structured != null) {
      let sBytes;
      try {
        sBytes = byteLengthOf(structured);
      } catch {
        return failReview(
          'INVALID_STRUCTURED_JUDGMENT',
          'Structured judgment must be JSON-serializable (no circular references or BigInt).'
        );
      }
      if (sBytes > this.limits.maxStructuredJudgmentBytes) {
        return failReview(
          'STRUCTURED_JUDGMENT_TOO_LARGE',
          `Structured judgment (${sBytes} bytes) exceeds limit (${this.limits.maxStructuredJudgmentBytes} bytes).`,
          { bytes: sBytes, maxStructuredJudgmentBytes: this.limits.maxStructuredJudgmentBytes }
        );
      }
    }

    let decisionRecord = null;
    const nowMs = this._now();
    if (decision && typeof decision === 'object' && decision.choice) {
      const actor = decision.decidedBy === undefined ? 'lead' : decision.decidedBy;
      if (!VALID_DECISION_ACTORS.has(actor)) {
        return failReview(
          'INVALID_DECISION_ACTOR',
          `decision.decidedBy must be 'user' or 'lead' (got '${String(actor)}').`
        );
      }
      const ackIds = Array.isArray(decision.acknowledgedDissentIds)
        ? decision.acknowledgedDissentIds.map((id) => String(id))
        : [];
      for (const ackId of ackIds) {
        const targetJudgment = review.judgments.find((j) => j.judgmentId === ackId);
        if (!targetJudgment || !isUnresolvedDissent(targetJudgment)) {
          return failReview(
            'INVALID_DISSENT_ACK',
            `acknowledgedDissentIds entry '${ackId}' does not reference an unresolved dissent in review '${reviewId}'.`
          );
        }
      }
      decisionRecord = {
        decisionId: makeReviewId('dec'),
        choice: String(decision.choice),
        rationale: String(decision.rationale ?? ''),
        acknowledgedDissentIds: ackIds,
        decidedBy: actor,
        createdAt: new Date(nowMs).toISOString(),
        // Explicit decision NEVER erases dissents or rewrites underlying test/verification facts.
        preservesDissents: true,
        doesNotOverrideVerification: true,
      };
    }

    const judgmentId = makeReviewId('jdg');
    const clonedHostMeta = hostMetadata ? structuredClone(hostMetadata) : null;
    const entry = {
      judgmentId,
      sourceType,
      stance,
      summary: String(summary ?? ''),
      reasoning: String(reasoning ?? ''),
      evidenceRefs: Array.isArray(evidenceRefs) ? evidenceRefs.map((e) => String(e)) : [],
      checkedScope: Array.isArray(checkedScope)
        ? checkedScope.map((s) => String(s))
        : typeof checkedScope === 'string' && checkedScope.trim()
          ? [checkedScope.trim()]
          : null,
      replyTo: replyTo ?? null,
      dissentRef: dissentRef ? String(dissentRef) : null,
      suggestedAction: suggestedAction ? String(suggestedAction) : null,
      structured: structured != null ? structuredClone(structured) : null,
      hostMetadata: clonedHostMeta,
      deliveryProof: clonedHostMeta?.deliveryProof ?? null,
      createdAt: new Date(nowMs).toISOString(),
      createdAtMs: nowMs,
      resolvedByDecisionId: null,
    };

    const deltaBytes = byteLengthOf(entry) + (decisionRecord ? byteLengthOf(decisionRecord) : 0);
    const budgetCheck = this._ensureByteBudget(deltaBytes);
    if (!budgetCheck.ok) return budgetCheck;

    review.judgments.push(entry);
    review.revision = (review.revision ?? 1) + 1;
    if (decisionRecord) {
      review.decisions.push(decisionRecord);
      const ackSet = new Set(decisionRecord.acknowledgedDissentIds);
      for (const j of review.judgments) {
        if (ackSet.has(j.judgmentId)) {
          j.resolvedByDecisionId = decisionRecord.decisionId;
        }
      }
    }

    const response = {
      ok: true,
      reviewId,
      judgmentId,
      revision: review.revision,
      sourceType,
      stance,
      judgmentCount: review.judgments.length,
      decisionId: decisionRecord?.decisionId ?? null,
      autoAccepted: false,
      experiencePromoted: false,
    };

    if (opKey) {
      this._recordOpKey(`record_judgment:${reviewId}:${opKey}`, jdgFingerprint, response);
    }
    return response;
  }

  /**
   * Read current review status, frozen target snapshot, live staleness, evidence tiers,
   * all judgments (including preserved dissents), and explicit decisions.
   */
  reviewStatus({ reviewId } = {}) {
    if (!reviewId) {
      return {
        ok: true,
        ephemeralInProcessOnly: true,
        restartedUnavailable: this.restartedUnavailable,
        openCount: this._countOpenReviews(),
        totalCount: this.reviews.size,
        reviews: [...this.reviews.values()].map((r) => ({
          reviewId: r.reviewId,
          state: r.state,
          revision: r.revision ?? 1,
          targetKind: r.targetSnapshot.kind,
          targetKey: r.targetKey,
          judgmentCount: r.judgments.length,
          unresolvedDissentCount: r.judgments.filter(isUnresolvedDissent).length,
          staleness: this._computeStaleness(r),
        })),
      };
    }

    const review = this.reviews.get(reviewId);
    if (!review) {
      return failReview('REVIEW_NOT_FOUND', `Review '${reviewId}' not found.`);
    }

    const staleness = this._computeStaleness(review);
    const evidenceTiers = this._computeEvidenceTiers(review);
    const unresolvedDissents = review.judgments
      .filter(isUnresolvedDissent)
      .map((j) => ({
        judgmentId: j.judgmentId,
        sourceType: j.sourceType,
        summary: j.summary,
        dissentRef: j.dissentRef,
        authorSessionId: j.hostMetadata?.authorSessionId ?? null,
      }));

    const liveJudgments = review.judgments.map((j) => {
      const cloned = structuredClone(j);
      const liveDelivery = this._resolveLiveDeliveryProof(j, review);
      cloned.deliveryProof = liveDelivery;
      if (cloned.hostMetadata) {
        cloned.hostMetadata.deliveryProof = liveDelivery;
      }
      return cloned;
    });

    return {
      ok: true,
      reviewId: review.reviewId,
      state: review.state,
      revision: review.revision ?? 1,
      ephemeralInProcessOnly: true,
      targetSnapshot: structuredClone(review.targetSnapshot),
      scope: [...review.scope],
      focus: review.focus,
      staleness,
      evidenceTiers,
      independenceDisclosure: structuredClone(review.independenceDisclosure),
      guidanceVisibility: review.guidanceVisibility,
      limitations: [...review.limitations],
      judgments: liveJudgments,
      unresolvedDissents,
      decisions: structuredClone(review.decisions),
      createdAt: review.createdAt,
      closedAt: review.closedAt,
      closeReason: review.closeReason,
    };
  }

  /**
   * Idempotently close a review. Preserves history & dissents, releases temporary correlation cache.
   * Never auto-accepts deliverables, promotes experiences, or stops subagents.
   */
  closeReview({ reviewId, reason = '', expectedRevision = null, opKey = null } = {}) {
    if (this.restartedUnavailable) {
      return failReview('SESSION_RESTARTED_UNAVAILABLE', 'In-process review session was invalidated by restart.');
    }
    const closeFingerprint = opKey
      ? fingerprintPayload({ reviewId, reason, expectedRevision })
      : null;
    if (opKey) {
      const replayOrConflict = this._checkOpKey(`close_review:${reviewId}:${opKey}`, closeFingerprint, opKey);
      if (replayOrConflict) return replayOrConflict;
    }

    const review = this.reviews.get(reviewId);
    if (!review) {
      return failReview('REVIEW_NOT_FOUND', `Review '${reviewId}' not found.`);
    }

    const currentRevision = review.revision ?? 1;
    if (expectedRevision !== null && expectedRevision !== undefined) {
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
        return failReview(
          'INVALID_EXPECTED_REVISION',
          'expectedRevision must be a positive integer.'
        );
      }
      if (expectedRevision !== currentRevision) {
        const unresolvedDissents = review.judgments
          .filter(isUnresolvedDissent)
          .map((j) => ({
            judgmentId: j.judgmentId,
            stance: j.stance,
            summary: j.summary,
            authorSessionId: j.hostMetadata?.authorSessionId ?? null,
          }));
        return failReview(
          'REVIEW_REVISION_CONFLICT',
          `Review '${reviewId}' is at revision ${currentRevision}, not expectedRevision ${expectedRevision}. Inspect new judgments before closing.`,
          {
            reviewId,
            expectedRevision,
            actualRevision: currentRevision,
            judgmentCount: review.judgments.length,
            unresolvedDissents,
          }
        );
      }
    }

    const alreadyClosed = review.state === 'closed';
    if (!alreadyClosed) {
      const nowMs = this._now();
      review.state = 'closed';
      review.revision = currentRevision + 1;
      review.closedAt = new Date(nowMs).toISOString();
      review.closedAtMs = nowMs;
      review.closeReason = String(reason ?? '');
    }

    // Release temporary correlation mappings referencing this review
    let releasedMappings = 0;
    for (const [k, entry] of this.correlationCache.entries()) {
      if (entry.reviewId === reviewId) {
        this.correlationCache.delete(k);
        releasedMappings += 1;
      }
    }

    const response = {
      ok: true,
      reviewId,
      state: 'closed',
      revision: review.revision ?? 1,
      alreadyClosed,
      releasedMappings,
      preservedJudgments: review.judgments.length,
      preservedUnresolvedDissents: review.judgments.filter(isUnresolvedDissent).length,
      autoAccepted: false,
      experiencePromoted: false,
      subagentsStopped: 0,
    };

    if (opKey) {
      this._recordOpKey(`close_review:${reviewId}:${opKey}`, closeFingerprint, response);
    }
    return response;
  }

  /**
   * Cache a temporary correlation entry (e.g. pending host run/message -> reviewId) with TTL & cap.
   */
  putCorrelation(token, key, entry) {
    if (token !== this._hostToken) {
      return failReview('UNAUTHORIZED_HOST_WRITE', 'Correlation cache write requires a trusted host token.');
    }
    if (this.restartedUnavailable) {
      return failReview('SESSION_RESTARTED_UNAVAILABLE', 'In-process review session was invalidated by restart.');
    }
    if (entry?.targetKey && this.forgottenTargets.has(entry.targetKey)) {
      return failReview('TARGET_FORGOTTEN', `Cannot cache correlation for forgotten target '${entry.targetKey}'.`);
    }
    this._pruneCorrelationCache();
    const k = String(key);
    const record = {
      ...structuredClone(entry),
      expiresAt: this._now() + this.limits.correlationCacheTtlMs,
    };
    this.correlationCache.delete(k);
    this.correlationCache.set(k, record);
    this._pruneCorrelationCache();
    return { ok: true, size: this.correlationCache.size };
  }

  getCorrelation(key) {
    this._pruneCorrelationCache();
    const entry = this.correlationCache.get(String(key));
    return entry ? structuredClone(entry) : null;
  }

  /**
   * Completely purge all reviews, judgments, opKey caches, and correlation entries referencing a forgotten target.
   * Adds tombstones so late-arriving host events cannot revive forgotten content.
   */
  forgetTarget({ kind, assignmentId = null, resultId = null, experienceId = null, planId = null } = {}) {
    const tKey = targetKeyOf({ kind, assignmentId, resultId, experienceId, planId });
    let removedReviews = 0;
    let removedCorrelations = 0;

    if (tKey) {
      this.forgottenTargets.add(tKey);
    } else if (kind === 'deliverable' && assignmentId) {
      this.forgottenTargets.add(`deliverable:${assignmentId}:*`);
    }

    const removedIds = new Set();
    for (const [revId, rev] of this.reviews.entries()) {
      const snap = rev.targetSnapshot;
      const matches =
        (tKey && rev.targetKey === tKey) ||
        (kind === 'experience' && experienceId && snap.kind === 'experience' && snap.experienceId === experienceId) ||
        (kind === 'plan' && planId && snap.planId === planId) ||
        (kind === 'deliverable' &&
          assignmentId &&
          snap.kind === 'deliverable' &&
          snap.assignmentId === assignmentId &&
          (!resultId || snap.resultId === resultId));
      if (matches) {
        this.forgottenTargets.add(rev.targetKey);
        this.reviews.delete(revId);
        removedIds.add(revId);
        removedReviews += 1;
      }
    }

    for (const [k, entry] of this.correlationCache.entries()) {
      if (removedIds.has(entry.reviewId) || (tKey && entry.targetKey === tKey)) {
        this.correlationCache.delete(k);
        removedCorrelations += 1;
      }
    }

    for (const [k, cached] of this.opKeys.entries()) {
      if (removedIds.has(cached?.reviewId)) {
        this.opKeys.delete(k);
      }
    }

    return {
      ok: true,
      targetKey: tKey,
      removedReviews,
      removedCorrelations,
      hostHistoryBoundaryNote:
        '已清理插件内存中的评议索引、意见摘要、关联缓存与幂等记录；DSH 宿主自身持有的会话日志边界由宿主策略决定。',
    };
  }

  /**
   * Mark in-process review state unavailable after a process restart (never pretends to recover from old prose).
   */
  markRestartUnavailable() {
    this.restartedUnavailable = true;
    this.correlationCache.clear();
  }

  listReviews() {
    const out = [];
    for (const r of this.reviews.values()) {
      out.push({
        reviewId: r.reviewId,
        state: r.state,
        targetKind: r.targetSnapshot.kind,
        judgmentCount: r.judgments.length,
        dissentCount: r.judgments.filter(isDissent).length,
        createdAt: r.createdAt,
        closedAt: r.closedAt,
      });
    }
    return out;
  }

  /**
   * Release open review state on harness shed or Agent disposal.
   */
  shed() {
    const openCount = this._countOpenReviews();
    this.reviews.clear();
    this.correlationCache.clear();
    this.opKeys.clear();
    return {
      ok: true,
      clearedOpenReviews: openCount,
      subagentsStopped: 0,
    };
  }

  dispose() {
    this.reviews.clear();
    this.correlationCache.clear();
    this.opKeys.clear();
    this.forgottenTargets.clear();
  }
}

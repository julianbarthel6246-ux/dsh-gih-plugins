import {
  createGihRuntime,
  ExperienceStore,
  ReviewSessionManager,
  REVIEW_LIMITS,
  JUDGMENT_INDEPENDENCE_PRINCIPLE,
  AUTONOMOUS_JUDGMENT_SUFFIX,
  composeBriefJudgmentPrinciple,
  extractBoundedReviewPayload,
  type GihConfig,
  type ExperienceClaimSpec,
  type RefuteExperienceResult,
} from '../../src/index.js';

// Positive consumer usage: valid workMode, claimSpec, and refuteExperience
const validConfig: GihConfig = {
  workMode: 'assisted',
  guardMode: 'balanced',
  recordPayloads: false,
};

const invalidConfig: GihConfig = {
  // @ts-expect-error invalid workMode must be rejected by strict consumer type-checking
  workMode: 'invalid_mode',
};

const store = new ExperienceStore();
const trace1 = store.recordTrace({
  capabilityId: 'gih_tokenize',
  version: '1.0.0',
  args: { text: 'Red blue RED' },
  ok: true,
  resultSummary: { words_length: 3 },
});

const spec: ExperienceClaimSpec = {
  field: 'words_length',
  operator: 'eq',
  expected: 3,
  applicability: 'exact input Red blue RED',
  scopeKind: 'sample',
};

const exp = store.recordExperience({
  taskContext: 'consumer type check',
  capabilityId: 'gih_tokenize',
  interpretationDescription: 'Red blue RED yields 3 words',
  claimSpec: spec,
  traceIds: [trace1.trace_id],
});

const trace2 = store.recordTrace({
  capabilityId: 'gih_tokenize',
  version: '1.0.0',
  args: { text: 'Red blue RED' },
  ok: true,
  resultSummary: { words_length: 1 },
});

const refuteRes: RefuteExperienceResult = store.refuteExperience({
  id: String(exp.id),
  counterexampleTraceId: trace2.trace_id,
  conflictBasis: 'same input returned 1 instead of 3',
  independentCheck: { field: 'words_length', operator: 'eq', expected: 3 },
});

void createGihRuntime;
void validConfig;
void invalidConfig;
void refuteRes;

// v3.2 consumer type verification
const rs = new ReviewSessionManager();
const prepRev = rs.prepareReview({
  target: { kind: 'plan', planId: 'plan-1' },
  focus: 'check budget and split',
});
const payload = extractBoundedReviewPayload([{ type: 'text', text: '{"reviewId":"rev_1","stance":"dissent"}' }]);
const briefNote: string | null = composeBriefJudgmentPrinciple({ includeJudgmentPrinciple: true });
const suffix: string = AUTONOMOUS_JUDGMENT_SUFFIX;
const maxOpen: number = REVIEW_LIMITS.MAX_OPEN_REVIEWS;
void prepRev;
void payload;
void briefNote;
void suffix;
const revStatus = rs.reviewStatus({ reviewId: 'rev_1' });
if (revStatus.ok && typeof revStatus.revision === 'number') {
  rs.closeReview({ reviewId: 'rev_1', expectedRevision: revStatus.revision, reason: 'done' });
}
void maxOpen;

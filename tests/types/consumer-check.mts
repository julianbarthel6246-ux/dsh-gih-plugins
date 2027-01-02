import {
  createGihRuntime,
  ExperienceStore,
  ReviewSessionManager,
  REVIEW_LIMITS,
  JUDGMENT_INDEPENDENCE_PRINCIPLE,
  AUTONOMOUS_JUDGMENT_SUFFIX,
  composeBriefJudgmentPrinciple,
  extractBoundedReviewPayload,
  nextResourcePreference,
  getPreferenceObjectives,
  sanitizePublicUrl,
  inspectUntrustedWebText,
  canonicalizeWriteTarget,
  writeTargetsOverlap,
  RuntimeAdmissionController,
  NativeCorrelationManager,
  RuntimeSignalTracker,
  ProjectMemoryStore,
  RuntimeStatusTracker,
  buildToolNameMap,
  parsePeerMetadata,
  extractRawFileTargetsSync,
  type GihConfig,
  type ExperienceClaimSpec,
  type RefuteExperienceResult,
  type ResourcePreference,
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

// v3.3 consumer type verification
const nextPref: ResourcePreference = nextResourcePreference('time', 'quality');
const objs: readonly string[] = getPreferenceObjectives(nextPref);
const v33Cfg: GihConfig = {
  workMode: 'assisted',
  resourcePreference: nextPref,
  orientation: 'auto',
  externalSuggestions: 'onDemand',
  advisorSuggestions: 'onDemand',
  diagnostics: 'summary',
  maxManagedConcurrent: 3,
};
const rt33 = createGihRuntime(null, v33Cfg);
const discMethods = rt33.awareness.discover({ view: 'methods', query: '反例' });
const urlCheck = sanitizePublicUrl('https://example.org/docs');
const textCheck = inspectUntrustedWebText('hello');
const pathCheck = canonicalizeWriteTarget('./out/a.json');
const overlapCheck: boolean = writeTargetsOverlap(['out/a.json'], ['out/b.json']);
void objs;
void discMethods;
void urlCheck;
void textCheck;
void pathCheck;
void overlapCheck;
rt33.dispose();

// v3.4 runtime module consumer type verification
const corr34 = new NativeCorrelationManager();
const adm34 = new RuntimeAdmissionController({ correlation: corr34 });
const sig34 = new RuntimeSignalTracker();
const mem34 = new ProjectMemoryStore({ mode: 'off' });
const st34 = new RuntimeStatusTracker();
const nm34 = buildToolNameMap({ toolNaming: 'auto' });
const peer34 = parsePeerMetadata({ extension: 'gih.peer.v1', provider: 'p', tool: 't', ownership: 'verifier' });
const ext34 = extractRawFileTargetsSync('write', { file_path: 'a.txt' });
void adm34;
void sig34;
void mem34;
void st34;
void nm34;
void peer34;
void ext34;
adm34.dispose();
corr34.dispose();

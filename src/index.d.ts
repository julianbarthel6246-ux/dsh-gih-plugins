export type GuardMode = 'permissive' | 'exploratory' | 'balanced' | 'strict';
export type TrustTier = 'host-policy' | 'T0-core' | 'T1-verified-plugin' | 'T2-community' | 'T3-ephemeral' | 'T3-untrusted';
export type McpTransport = 'stdio' | 'streamable-http' | 'mock';
export type CapabilityProfile =
  | 'reasoning'
  | 'coding'
  | 'fast'
  | 'vision'
  | 'long-context'
  | 'verification'
  | 'local-offline';
export type ExperienceStatus = 'unverified_hypothesis' | 'verified' | 'refuted' | 'superseded';

export type OrgManageAction =
  | 'describe_action' | 'check_org' | 'revise_org' | 'close_org'
  | 'prepare_assignment' | 'bind_assignment' | 'org_status'
  | 'record_deliverable' | 'record_verification' | 'compare_deliverables' | 'accept_deliverable'
  | 'prepare_review' | 'record_judgment' | 'review_status' | 'close_review'
  | 'challenge_experience' | 'refute_experience' | 'forget_experience'
  | 'sketch_org' | 'activate_org' | 'downscale_budget' | 'shed'
  | 'check_graph' | 'run_graph' | 'filter_forms' | 'trace_form' | 'trace_dsh_op' | 'diagnose_antipattern'
  | 'activate_tools'
  | 'deactivate_tools'
  | 'add_node'
  | 'connect'
  | 'snapshot'
  | 'diff'
  | 'rollback_topology'
  | 'topology_analyze'
  | 'plan_activation'
  | 'suggest_alternatives'
  | 'model_route'
  | 'model_verify_pair'
  | 'ledger_verify'
  | 'blackboard_write'
  | 'blackboard_claim'
  | 'blackboard_read'
  | 'preview_batch' | 'reserve_batch' | 'release_batch' | 'prepare_native_batch' | 'session_report' | 'source_status'
  | 'status';

export interface GihConfig {
  catalogPath?: string;
  modelCatalogPath?: string;
  knowledgeDir?: string;
  skillsDir?: string;
  experienceStoragePath?: string | null;
  ledgerStoragePath?: string | null;
  storageBaseDir?: string | null;
  registerSkills?: boolean;
  workMode?: WorkMode;
  resourcePreference?: ResourcePreference;
  orientation?: OrientationSetting;
  externalSuggestions?: SuggestionToggle;
  advisorSuggestions?: SuggestionToggle;
  diagnostics?: DiagnosticsSetting;
  runtimeIntegration?: 'off' | 'observe' | 'protect';
  runtimeHints?: 'auto' | 'off';
  projectMemory?: 'off' | 'project';
  localTrace?: 'off' | 'session';
  toolNaming?: 'auto' | 'prefixed';
  maxManagedConcurrent?: number;
  /** DSH only. Expose discovery, inspection and activation at startup. */
  minimalBootstrap?: boolean;
  bootstrapMode?: BootstrapMode;
  lazyBootstrap?: boolean;
  maxCompositeOutputBytes?: number;
  /** Standalone trusted fixtures only. Rejected by the DSH plugin. */
  allowTrustedLocalScripts?: boolean;
  recordPayloads?: boolean;
  enableProactiveHints?: boolean;
  injectL0Overview?: boolean;
  guardMode?: GuardMode;
  maxSteps?: number;
  maxSubagentDepth?: number;
  maxActiveTools?: number;
  ephemeralTimeoutMs?: number;
  maxContextTokens?: number;
}

export interface HostMessage {
  role: string;
  content: string;
  [key: string]: unknown;
}

export interface HostToolDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

export interface HostContext {
  tools?: {
    register?: (def: HostToolDefinition) => unknown;
    execute?: (name: string, args?: Record<string, unknown>) => Promise<unknown>;
    [key: string]: unknown;
  };
  skills?: {
    register?: (skill: Record<string, unknown>) => unknown;
    [key: string]: unknown;
  };
  storageDomain?: {
    get?: (key: string) => Promise<unknown> | unknown;
    set?: (key: string, value: unknown) => Promise<unknown> | unknown;
    delete?: (key: string) => Promise<boolean> | boolean;
    list?: (prefix: string) => Promise<string[]> | string[];
    appendLog?: (namespace: string, entry: Record<string, unknown>) => Promise<unknown> | unknown;
    readLog?: (namespace: string, options?: { limit?: number }) => Promise<Array<Record<string, unknown>>> | Array<Record<string, unknown>>;
  };
  compaction?: {
    compactNow?: (agent?: unknown) => Promise<unknown> | unknown;
  };
  effect?: (factory: () => () => void) => void;
  currentAgent?: unknown;
  emitPreStep?: (payload: { messages?: HostMessage[]; userText?: string; [key: string]: unknown }) => Promise<{ kind?: string; messages?: HostMessage[]; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface StandaloneHost extends HostContext {
  emitPreStep: (payload: { messages?: HostMessage[]; userText?: string; [key: string]: unknown }) => Promise<{ kind?: string; messages?: HostMessage[]; [key: string]: unknown }>;
}

export interface CapabilityState {
  registered: boolean;
  installed: boolean;
  enabled: boolean;
  visible: boolean;
  authorized: boolean | null;
}

export interface CapabilityEntry {
  id: string;
  name?: string;
  domain: string;
  kind: string;
  source?: string;
  purpose?: string;
  description?: string;
  install_hint?: string;
  trust_tier?: TrustTier;
  side_effects?: string;
  reversible?: boolean;
  dependencies?: string[];
  permissions?: string[];
  requiredEnv?: string[];
  requiredBinaries?: string[];
  limitations?: string;
  alternatives?: string[];
  authoritative_contract?: Record<string, unknown>;
  state: CapabilityState;
  [key: string]: unknown;
}

export interface DomainSummary {
  domain: string;
  count: number;
  installedCount?: number;
  [key: string]: unknown;
}

export interface DiscoveredCapability extends CapabilityEntry {
  score: number;
  matchReasons?: string[];
  matchNote?: string;
}

export interface DiscoveryResult {
  ok?: boolean;
  code?: string;
  error?: string;
  level?: string;
  view?: DiscoveryView;
  query: string;
  matchQuality?: 'strong' | 'partial' | 'none' | 'browse';
  totalMatched: number;
  returned?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  catalogRevision?: number;
  capabilities: DiscoveredCapability[];
  opportunities?: Array<Record<string, unknown>>;
  opportunitiesReturned?: number;
  methods?: Array<Record<string, unknown>>;
  methodsTotalMatched?: number;
  methodsReturned?: number;
  executed?: boolean;
  networkCallMade?: boolean;
  anyReady?: boolean;
  hostWebCapabilities?: Array<Record<string, unknown>>;
  suggestedQueries?: Array<Record<string, unknown>>;
  observedSources?: ExternalSourceSummary[];
  rewriteHint?: string;
}

export interface LearningPacket {
  found: boolean;
  level?: string;
  capability?: CapabilityEntry;
  guidance?: Record<string, unknown> | string;
  recent_factual_traces?: ReadonlyArray<ExperienceTrace>;
  related_experiences?: ExperienceEntry[];
  error?: string;
}

export interface DryRunResult {
  ok: boolean;
  capabilityId?: string;
  stage?: string;
  output?: unknown;
  durationMs?: number;
  error?: string;
  diagnosis?: Record<string, unknown>;
  alternatives?: string[];
}

export interface GuardDecision {
  kind: 'allow' | 'deny' | 'warn';
  reason?: string;
  tool?: string;
}

export interface GuardStatus {
  mode: GuardMode;
  stepCount: number;
  maxSteps: number;
  maxSubagentDepth: number;
  maxActiveTools: number;
  ephemeralTimeoutMs: number;
  auditEntries: number;
}

export interface LedgerEvent<TPayload = Record<string, unknown>> {
  readonly seq: number;
  readonly ts: string;
  readonly type: string;
  readonly actor: string;
  readonly correlationId: string | null;
  readonly payload: Readonly<TPayload>;
  readonly prevHash: string;
  readonly hash: string;
}

export interface LedgerChainVerification {
  valid: boolean;
  brokenAtSeq: number | null;
  reason: string | null;
}

export interface LedgerStats {
  totalEvents: number;
  lastSeq: number;
  lastHash: string;
  types: Record<string, number>;
  actors: Record<string, number>;
  firstTs: string | null;
  lastTs: string | null;
  chainValid: boolean;
  storagePath: string | null;
}

export interface TopologyNode {
  id: string;
  kind: string;
  role: string;
  metadata: Record<string, unknown>;
}

export interface TopologyEdge {
  from: string;
  to: string;
  relation: string;
  weight: number;
}

export interface TopologySnapshot {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
}

export interface TopologyMetrics {
  nodeCount: number;
  edgeCount: number;
  density: number;
  maxDepth: number;
  fanOut: Record<string, number>;
  hubNodes: string[];
  isolatedNodes: string[];
}

export interface CriticalPathResult {
  ok: boolean;
  path: string[];
  totalWeight: number;
  error?: string;
  cycles?: string[][];
}

export interface DependencyResolution {
  capabilityId: string;
  found: boolean;
  order: string[];
  missing: string[];
  cycles: string[][];
  graph: Record<string, string[]>;
}

export interface ReadinessChecks {
  installed: boolean;
  enabled: boolean;
  authorized: boolean;
  env: boolean;
  binaries: boolean;
  dependencies: boolean;
}

export interface ReadinessResult {
  capabilityId: string;
  found: boolean;
  ready: boolean;
  checks: ReadinessChecks;
  missingEnv: string[];
  missingBinaries: string[];
  missingDependencies: string[];
  install_hint: string;
}

export interface AlternativeSuggestion {
  id: string;
  name?: string;
  domain: string;
  kind: string;
  explicit: boolean;
  ready: boolean;
  installed: boolean;
  authorized: boolean;
  trust_tier?: TrustTier;
  score: number;
  install_hint: string;
}

export interface ActivationPlan {
  requested: string[];
  order: string[];
  canActivateAll: boolean;
  ready: string[];
  missingCapabilities: string[];
  toInstall: string[];
  toEnable: string[];
  toAuthorize: string[];
  missingEnv: string[];
  missingBinaries: string[];
  cycles: string[][];
  steps: Array<{
    id: string;
    ready: boolean;
    checks: ReadinessChecks;
    missingEnv: string[];
    missingBinaries: string[];
    install_hint: string;
  }>;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface McpFingerprintResult {
  serverName: string;
  hash: string;
  previousHash: string | null;
  drifted: boolean;
  toolCount: number;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: '2.0';
  id: number | string | null;
  result: T;
}

export interface McpRpcClientOptions {
  serverName?: string;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  requestTimeoutMs?: number;
  timeoutMs?: number;
  mcpBridge?: McpBridge;
  protocolVersion?: string;
  bridge?: McpBridge | null;
  mockTools?: McpToolDefinition[];
  mockHandlers?: Record<string, (args: Record<string, unknown>) => unknown> | ((toolName: string, args: Record<string, unknown>) => unknown);
  mockServerInfo?: { name: string; version: string };
  fetchImpl?: typeof fetch;
}

export interface McpRpcStatus {
  serverName: string;
  transport: McpTransport;
  initialized: boolean;
  closed: boolean;
  sessionId: string | null;
  serverInfo: { name: string; version: string } | null;
  pendingCount: number;
}

export interface ModelEntry {
  id: string;
  provider: string;
  model: string;
  family: string;
  capabilities: CapabilityProfile[];
  contextWindow: number;
  maxOutputTokens?: number;
  costPer1kInput: number;
  costPer1kOutput: number;
  latencyTier: 'ultra_low' | 'low' | 'medium' | 'high' | string;
  latencyMs: number;
  supportsTools: boolean;
  supportsVision: boolean;
  local: boolean;
  [key: string]: unknown;
}

export interface ModelRouteOptions {
  profile?: CapabilityProfile | null;
  minContextWindow?: number;
  maxCostPer1kInput?: number;
  maxCostPer1kOutput?: number;
  maxLatencyMs?: number;
  maxLatencyTier?: 'ultra_low' | 'low' | 'medium' | 'high' | null;
  requireTools?: boolean;
  requireVision?: boolean;
  localOnly?: boolean;
  excludeFamilies?: string[];
  excludeIds?: string[];
}

export interface PiAiAdapterConfig {
  provider: string;
  model: string;
  id: string;
  contextWindow: number;
  maxTokens?: number;
  supportsTools: boolean;
  supportsVision: boolean;
}

export interface ModelRouteResult {
  profile: CapabilityProfile;
  primary: ModelEntry;
  fallbacks: ModelEntry[];
  score: number;
  adapterConfig: PiAiAdapterConfig;
  fallbackConfigs: PiAiAdapterConfig[];
  reason: string;
}

export interface CrossVerificationPair {
  primary: ModelEntry;
  verifier: ModelEntry;
  independentFamily: boolean;
  independentProvider: boolean;
  verifierAdapterConfig: PiAiAdapterConfig;
}

export interface BundleManifestValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalized: {
    name: string | null;
    version: string | null;
    type: string;
    patch: string | null;
    client: Record<string, unknown> | null;
    engines: Record<string, string>;
    peerDependencies: string[];
  } | null;
}

export interface DiscoveredSkill {
  directory: string;
  filePath: string;
  name: string;
  description: string;
  whenToUse: string | null;
  userInvocable: boolean;
  disableModelInvocation: boolean;
  metadata: Record<string, unknown>;
  bodyLength: number;
}

export interface SkillDiscoveryResult {
  skills: DiscoveredSkill[];
  invalid: Array<{ directory: string; filePath: string; errors: string[] }>;
  total: number;
}

export interface KnowledgeEntry {
  id: string;
  title: string;
  type: string;
  disciplines: string[];
  core_idea?: string;
  when_not_to_use?: string;
  [key: string]: unknown;
}

export interface KnowledgeGraphNeighbor {
  target: string;
  relation: string;
  note?: string;
}

export interface ExperienceTrace {
  readonly trace_id: string;
  readonly capability: { readonly id: string; readonly version: string };
  readonly action: string;
  readonly observed_result: string;
  readonly ok: boolean;
  readonly timestamp: string;
}

export interface ExperienceEntry {
  experience_id: string;
  capability: { id: string; version: string };
  task_context: string;
  interpretation: {
    description: string;
    status: ExperienceStatus;
    [key: string]: unknown;
  };
  evidence: { trace_ids: string[]; legacy_unlinked?: boolean };
  [key: string]: unknown;
}

export interface InspectorSnapshot {
  generatedAt?: string;
  profile?: string;
  totalCapabilities: number;
  domainCount: number;
  knowledgeEntries?: number;
  disciplineCount?: number;
  skillsCount?: number;
  activeTools?: string[];
  ephemeralTools?: string[];
  nodeCount?: number;
  blackboardCount?: number;
  ledgerEvents?: number;
  capabilities?: Array<Record<string, unknown>>;
  topology?: {
    nodeCount?: number;
    activeTools?: string[];
    ephemeralTools?: string[];
    nodes?: Array<Record<string, unknown>>;
  };
  blackboard?: Array<Record<string, unknown>>;
  experiences?: Array<Record<string, unknown>>;
  guard?: Partial<GuardStatus>;
  observer?: Record<string, unknown>;
}

export declare class DshAdapter {
  constructor(ctx: HostContext);
  registerTool(toolDef: HostToolDefinition): () => void;
  setActiveTools(toolNames: string[]): { scheduledCount: number; effectiveOnStep: number; activeToolsScheduled: string[] };
  advanceStep(): { step: number; frozenToolNames: string[] };
  getFrozenActiveTools(): string[];
  onPreStep(handler: (payload: Record<string, unknown>, next: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>): () => void;
  onPreExecute(handler: (execution: Record<string, unknown>, next: () => Promise<GuardDecision>) => Promise<GuardDecision>): () => void;
  onToolResult(handler: (result: Record<string, unknown>) => Promise<void> | void): () => void;
  registerSkill(skill: Record<string, unknown>): () => void;
  addDisposer(fn: () => void): void;
  dispose(): void;
}

export declare class CapabilityRegistry {
  constructor();
  onChange(listener: (reason: 'catalog' | 'state') => void): () => void;
  loadCatalogFile(filePath: string): number;
  register(entry: CapabilityEntry): CapabilityEntry;
  unregister(id: string): boolean;
  get(id: string): CapabilityEntry | undefined;
  list(filters?: { domain?: string; kind?: string; installedOnly?: boolean; authorizedOnly?: boolean }): CapabilityEntry[];
  setState(id: string, patch: Partial<CapabilityState>): CapabilityEntry | undefined;
  getDomainsSummary(): DomainSummary[];
}

export declare class CapabilityAwareness {
  constructor(registry: CapabilityRegistry, options?: { enableProactiveHints?: boolean; methodCatalog?: MethodCatalog | null });
  getL0Overview(options?: { workMode?: WorkMode | 'dual' | 'off'; resourcePreference?: ResourcePreference }): { overview: string; stats: { totalCapabilities: number; domainCount: number; domains: string[] } };
  discover(options?: {
    query?: string;
    view?: DiscoveryView;
    domain?: string;
    kind?: string;
    installedOnly?: boolean;
    networkForbidden?: boolean;
    limit?: number;
    cursor?: string | null;
    declaredInCurrentStep?: Set<string> | null;
    workMode?: WorkMode | 'dual' | 'off';
    resourcePreference?: ResourcePreference;
    externalSuggestions?: SuggestionToggle;
    advisorSuggestions?: SuggestionToggle;
    sourceLedger?: ExternalSourceLedger | null;
    agentId?: string | null;
    webReadiness?: Record<string, string> | null;
  }): DiscoveryResult;
  inspect(id: string, options?: { depth?: 'summary' | 'full'; declaredInCurrentStep?: Set<string> | null }): { found: boolean; level?: string; capability?: CapabilityEntry; error?: string };
  suggestForContext(userText: string, options?: Record<string, unknown>): { note: string; candidates: string[] } | null;
  dispose(): void;
}

export declare class CapabilityLearning {
  constructor(options: { registry: CapabilityRegistry; awareness: CapabilityAwareness; experience?: ExperienceStore });
  getLearningPacket(id: string): LearningPacket;
  preview(id: string, args: Record<string, unknown>): Record<string, unknown>;
  dryRun(options: {
    capabilityId: string;
    args?: Record<string, unknown>;
    executor?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
    timeoutMs?: number;
  }): Promise<DryRunResult>;
  diagnoseError(capabilityId: string, errorMessage: string): Record<string, unknown>;
}

export declare class CapabilityFactory {
  constructor(options: { adapter: DshAdapter; registry: CapabilityRegistry; guard: LightGuard });
  createEphemeralScript(spec: {
    name: string;
    purpose?: string;
    code: string;
    tests?: Array<{ input: Record<string, unknown>; expected: unknown }>;
  }): Promise<Record<string, unknown>>;
  createEphemeralPython(spec: {
    name: string;
    purpose?: string;
    code: string;
    tests?: Array<{ input: Record<string, unknown>; expected: unknown }>;
  }): Promise<Record<string, unknown>>;
  createCompositeTool(spec: {
    name: string;
    purpose?: string;
    steps: Array<Record<string, unknown>>;
    hostExecutor: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
  }): Promise<Record<string, unknown>>;
  draftSkill(spec: { name: string; description: string; instructions: string; whenToUse?: string }): Record<string, unknown>;
  proposePersistentBundle(spec: Record<string, unknown>): Record<string, unknown>;
  listEphemeral(): string[];
  cleanupAll(): void;
}

export declare class SubagentOrchestrator {
  blackboard: Map<string, Record<string, unknown>>;
  constructor(options?: { guard?: LightGuard; observer?: RuntimeObserver });
  blackboardWrite(key: string, value: unknown, options?: { owner?: string; metadata?: Record<string, unknown> }): Record<string, unknown>;
  blackboardClaim(key: string, owner: string): { ok: boolean; conflict?: boolean; owner?: string; entry?: Record<string, unknown> };
  blackboardRead(key?: string): Record<string, unknown>;
  parallelFanout(options: { tasks: Array<{ id: string; role?: string; run: () => Promise<unknown> }> }): Promise<{ ok: boolean; succeeded: number; failed: number; results: Array<Record<string, unknown>> }>;
  crossVerify(options: { originalTask: string; candidateOutput: unknown; verifier: (payload: Record<string, unknown>) => Promise<Record<string, unknown>> }): Promise<{ isolatedColdStart: boolean; verdict: Record<string, unknown> }>;
}

export declare class ContextMemoryBridge {
  constructor(options?: { maxContextTokens?: number; compactionHandler?: (() => Promise<unknown>) | null });
  estimateTokens(messages: HostMessage[] | string): number;
  updateUsage(messages: HostMessage[]): Record<string, unknown>;
  getContextStatus(): Record<string, unknown>;
  setWorkingMemory(key: string, value: unknown, options?: { pinned?: boolean; force?: boolean; ttlMs?: number; detectConflicts?: boolean; provenance?: string; scope?: string }): Record<string, unknown>;
  getWorkingMemory(key: string): { found: boolean; value?: unknown; pinned?: boolean; branch?: string };
  deleteWorkingMemory(key: string): { ok: boolean; reason?: string };
  createBranch(name: string): Record<string, unknown>;
  switchBranch(name: string): Record<string, unknown>;
  requestCompaction(): Promise<Record<string, unknown>>;
}

export declare class RuntimeObserver {
  constructor(options?: { maxEvents?: number });
  recordEvent(type: string, data?: Record<string, unknown>): void;
  recordToolCall(info: { name: string; ok: boolean; durationMs?: number }): void;
  getSnapshot(): Record<string, unknown>;
}

export declare class OrgKnowledgeSpace {
  entries: Map<string, KnowledgeEntry>;
  graphAdjacency: Map<string, KnowledgeGraphNeighbor[]>;
  constructor();
  loadDirectory(dirPath: string): number;
  validate(): { ok: boolean; entryCount: number; coveredDisciplines: string[]; missingDisciplines: string[]; errors: string[] };
  getNeighbors(id: string): KnowledgeGraphNeighbor[];
  query(options?: { query?: string; id?: string; discipline?: string; type?: string; limit?: number; offset?: number; layer?: 'form'|'mechanism'|'dsh_operation'|'antipattern'|'all'; includeGraph?: boolean; includeBody?: boolean }): {
    totalMatched?: number;
    entries?: KnowledgeEntry[];
    results?: Record<string,unknown>[];
    layeredSuggestions?: Record<string,unknown>[];
    nextOffset?: number|null;
    found?:boolean;
    [field:string]:unknown;
  };
  getEntry(id:string, page?:{offset?:number;limit?:number}): Record<string,unknown>;
  traceFormToDsh(formId:string): Record<string,unknown>;
  traceDshToForms(id:string, page?:{offset?:number;limit?:number}): Record<string,unknown>;
  filterForms(criteria?:Record<string,unknown>): Record<string,unknown>;
  diagnoseAntipattern(query:string, options?:{limit?:number}): Record<string,unknown>;
  getLayerStats(): Record<string,number>;
}

export type ClaimOperator = 'eq' | 'neq' | 'gte' | 'gt' | 'lte' | 'lt' | 'includes' | 'length_eq' | 'length_gte';

export interface ExperienceClaimSpec {
  field?: string | null;
  metric?: string | null;
  operator: ClaimOperator;
  expected: unknown;
  applicability?: string | null;
  scopeKind?: 'sample' | 'class';
  claimKind?: 'metric' | 'availability';
  applicabilityDomain?: unknown;
}

export interface RecordTraceInput {
  capabilityId: string;
  capabilityVersion?: string;
  version?: string;
  contractHash?: string | null;
  parentTraceId?: string | null;
  action?: string | null;
  observedResult?: unknown;
  delivered?: boolean;
  executed?: boolean;
  executionOk?: boolean;
  ok?: boolean;
  businessOk?: boolean | 'unknown';
  error?: string | null;
  code?: string | null;
  errorCode?: string | null;
  stage?: string | null;
  stepIndex?: number | null;
  proposalHash?: string | null;
  fieldPath?: string | null;
  durationMs?: number;
  dryRunOnly?: boolean;
  args?: unknown;
  inputDigest?: string | null;
  argsSummary?: Record<string, unknown> | null;
  resultSummary?: Record<string, unknown> | null;
}

export interface RecordExperienceInput {
  taskContext: string;
  capabilityId: string;
  actionDescription?: string;
  observedResultDescription?: string;
  interpretationDescription: string;
  applicabilityConditions?: string[];
  claimSpec?: ExperienceClaimSpec | null;
  traceIds: string[];
  sourceIds?: string[];
  supersedesId?: string | null;
  expectedRevision?: number | null;
  ttlMs?: number | null;
}

export interface RefuteExperienceInput {
  id: string;
  counterexampleTraceId: string;
  claim?: string;
  conflictBasis?: string;
  independentCheck?: Record<string, unknown> | null;
  applicability?: string | null;
  note?: string;
  expectedRevision?: number | null;
}

export interface RefuteExperienceResult {
  ok: boolean;
  refuted?: boolean;
  downgradedTo?: 'challenge' | 'scope_changed';
  code?: string;
  downgradeReason?: string;
  id?: string;
  status?: ExperienceStatus;
  disputed?: boolean;
  revision?: number;
  applicabilityFlags?: Record<string, boolean>;
  challenge?: Record<string, unknown>;
  counterexample?: Record<string, unknown>;
  experience?: Record<string, unknown>;
  note?: string;
  error?: string;
}

export declare class ExperienceStore {
  constructor(options?: {
    storagePath?: string | null;
    maxTraces?: number;
    maxExperiences?: number;
    ttlMs?: number;
    namespace?: string | null;
    allowPersistence?: boolean;
  });
  recordTrace(trace: RecordTraceInput): Readonly<ExperienceTrace>;
  getRecentTraces(capabilityId?: string, limit?: number): ReadonlyArray<ExperienceTrace>;
  recordExperience(entry: RecordExperienceInput): Record<string, unknown>;
  challengeExperience(opts: { id: string; reason: string; challenger?: string; counterexampleTraceId?: string | null; expectedRevision?: number | null }): Record<string, unknown>;
  refuteExperience(opts: RefuteExperienceInput): RefuteExperienceResult;
  refuteWithCounterexample(
    experienceId: string,
    opts: { counterexampleTraceId: string; note?: string; claim?: string; conflictBasis?: string; independentCheck?: Record<string, unknown> | null; applicability?: string | null }
  ): RefuteExperienceResult;
  forgetExperience(opts: { id: string; reason?: string; expectedRevision?: number | null }): Record<string, unknown>;
  promoteToSkillDraft(experienceId: string): { ok: boolean; name?: string; kind?: string; installed?: boolean; content?: string; error?: string };
  updateStatus(experienceId: string, status: ExperienceStatus, reason?: string, opts?: { verification?: Record<string, unknown> | null; expectedRevision?: number | null }): Record<string, unknown>;
  deleteExperience(experienceId: string): boolean;
  query(options?: { query?: string; capabilityId?: string; includeRefuted?: boolean; limit?: number }): { experiences: ExperienceEntry[]; totalMatched?: number };
}

export declare class LightGuard {
  mode: GuardMode;
  constructor(options?: { mode?: GuardMode; maxSteps?: number; maxSubagentDepth?: number; maxActiveTools?: number; ephemeralTimeoutMs?: number });
  recordAudit(entry: { kind: string; tool?: string; reason?: string; [key: string]: unknown }): void;
  checkToolExecution(info: { name: string; args?: Record<string, unknown>; registry?: CapabilityRegistry; depth?: number }): GuardDecision;
  checkSubagentSpawn(depth: number): GuardDecision;
  getStatus(): GuardStatus;
}

export declare class OrganizationInterface {
  topology: {
    nodes: Map<string, Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
    activeTools: Set<string>;
  };
  constructor(deps: {
    adapter: DshAdapter;
    registry: CapabilityRegistry;
    awareness: CapabilityAwareness;
    learning: CapabilityLearning;
    factory: CapabilityFactory;
    orchestrator: SubagentOrchestrator;
    contextBridge: ContextMemoryBridge;
    knowledge: OrgKnowledgeSpace;
    experience: ExperienceStore;
    guard: LightGuard;
    observer: RuntimeObserver;
    hostExecutor: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
    eventLedger?: EventLedger | null;
    topologyEngine?: TopologyEngine | null;
    dependencyResolver?: DependencyResolver | null;
    modelRouter?: MultiModelRouter | null;
  });
  mountMetaTools(options?: { single?: boolean; workMode?: WorkMode | 'dual' | 'off' | null }): string[];
  handleCapCreate(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  handleCtxManage(args: Record<string, unknown>, messages?: HostMessage[]): Promise<Record<string, unknown>>;
  handleOrgManage(action: OrgManageAction | string, params?: Record<string, unknown>, exec?: Record<string, unknown> | null): Record<string, unknown>;
  cleanupEphemeral(): void;
  dispose(): void;
}

export declare class EventLedger {
  storagePath: string | null;
  readonly size: number;
  constructor(options?: { storagePath?: string | null; autoLoad?: boolean });
  append<TPayload = Record<string, unknown>>(event: { type: string; actor?: string; payload?: TPayload; correlationId?: string | null }): LedgerEvent<TPayload>;
  query(filter?: { type?: string; actor?: string; correlationId?: string | null; since?: string | Date; until?: string | Date; limit?: number }): LedgerEvent[];
  replay<TState>(reducer: (state: TState, event: LedgerEvent) => TState, initialState: TState): TState;
  getTimeline(correlationId: string): LedgerEvent[];
  verifyChain(): LedgerChainVerification;
  exportJsonl(): string;
  stats(): LedgerStats;
}

export declare class TopologyEngine {
  nodes: Map<string, TopologyNode>;
  edges: Map<string, TopologyEdge>;
  constructor();
  addNode(node: { id: string; kind?: string; role?: string; metadata?: Record<string, unknown> }): TopologyNode;
  removeNode(id: string): boolean;
  addEdge(edge: { from: string; to: string; relation?: string; weight?: number }): TopologyEdge;
  removeEdge(from: string, to: string): boolean;
  detectCycles(): { hasCycles: boolean; cycles: string[][] };
  topologicalSort(): string[];
  getCriticalPath(): CriticalPathResult;
  getMetrics(): TopologyMetrics;
  extractSubgraph(rootId: string): TopologyEngine;
  toMermaid(): string;
  toDot(): string;
  snapshot(): TopologySnapshot;
  restore(snap: TopologySnapshot): this;
}

export declare class DependencyResolver {
  registry: CapabilityRegistry;
  constructor(options: { registry: CapabilityRegistry });
  resolveDependencies(capabilityId: string): DependencyResolution;
  checkReadiness(capabilityId: string, options?: { env?: Record<string, string | undefined>; availableBinaries?: Set<string> | string[] | null }): ReadinessResult;
  suggestAlternatives(capabilityId: string, context?: { domain?: string; env?: Record<string, string | undefined>; availableBinaries?: Set<string> | string[] | null }): AlternativeSuggestion[];
  planActivation(capabilityIds?: string[], context?: { env?: Record<string, string | undefined>; availableBinaries?: Set<string> | string[] | null }): ActivationPlan;
}

export declare class StorageAdapter {
  backend: 'dsh-storage-domain' | 'filesystem' | 'memory';
  baseDir: string | null;
  constructor(options?: { ctx?: HostContext | null; baseDir?: string | null });
  get<T = unknown>(namespace: string, key: string): Promise<T | undefined>;
  set<T = unknown>(namespace: string, key: string, value: T): Promise<T>;
  delete(namespace: string, key: string): Promise<boolean>;
  list(namespace: string): Promise<string[]>;
  appendLog<T extends Record<string, unknown> = Record<string, unknown>>(namespace: string, record?: T): Promise<T & { ts: string }>;
  readLog<T extends Record<string, unknown> = Record<string, unknown>>(namespace: string, options?: { limit?: number }): Promise<Array<T & { ts: string }>>;
}

export declare class McpBridge {
  constructor();
  fingerprintToolList(serverName: string, tools: McpToolDefinition[]): McpFingerprintResult;
  repin(serverName: string, hash: string): void;
  generateDshMcpBundle(spec: { serverId: string; transport: 'stdio' | 'streamable-http'; command?: string; args?: string[]; url?: string; envKeys?: string[]; description?: string }): { pkgName: string; packageJson: Record<string, unknown>; cordisPatchYml: string; serverConfig: Record<string, unknown> };
  loadPresetsFile(filePath: string): { stacks: Record<string, { description?: string; servers: Array<Record<string, unknown>> }> };
}

export declare class McpRpcClient {
  serverName: string;
  transport: McpTransport;
  serverCapabilities: Record<string, unknown> | null;
  serverInfo: { name: string; version: string } | null;
  bridge: McpBridge | null;
  constructor(options?: McpRpcClientOptions);
  buildRequest(method: string, params?: Record<string, unknown>): JsonRpcRequest;
  buildNotification(method: string, params?: Record<string, unknown>): JsonRpcNotification;
  parseResponse<T = unknown>(raw: string | Record<string, unknown>, expectedId?: number | string | null): JsonRpcResponse<T>;
  sendRequest<T = unknown>(method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse<T>>;
  sendNotification(method: string, params?: Record<string, unknown>): Promise<void>;
  initialize(clientInfo?: { name: string; version: string }): Promise<{ protocolVersion: string; capabilities: Record<string, unknown>; serverInfo: { name: string; version: string } }>;
  listTools(options?: { cursor?: string; checkDrift?: boolean }): Promise<{ tools: McpToolDefinition[]; nextCursor: string | null; drift: McpFingerprintResult | null }>;
  callTool(name: string, args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
  getStatus(): McpRpcStatus;
}

export declare class MultiModelRouter {
  models: ModelEntry[];
  maxFallbacks: number;
  constructor(options?: { models?: ModelEntry[] | null; catalogPath?: string | null; maxFallbacks?: number });
  loadCatalog(filePath: string): number;
  getModel(modelId: string): ModelEntry | null;
  filterCandidates(options?: ModelRouteOptions): ModelEntry[];
  toPiAiConfig(model: ModelEntry): PiAiAdapterConfig;
  route(options?: ModelRouteOptions): ModelRouteResult;
  getFallbackChain(primaryModelId: string, profile?: CapabilityProfile, constraints?: ModelRouteOptions): ModelEntry[];
  selectCrossVerificationPair(primaryModelId: string, constraints?: ModelRouteOptions): CrossVerificationPair;
}

export declare class DshEcosystemBridge {
  constructor();
  validateBundleManifest(manifestInput: Record<string, unknown> | string): BundleManifestValidation;
  generatePluginPatch(plugins: Array<{ id?: string; name: string; config?: Record<string, unknown> }> | { id?: string; name: string; config?: Record<string, unknown> }, options?: { action?: 'insert' | 'replace'; header?: string }): string;
  parseSkillFrontmatter(markdown: string): { frontmatter: Record<string, unknown> | null; body: string; error: string | null };
  discoverLocalSkills(skillsDir: string): SkillDiscoveryResult;
}

export interface GihRuntime {
  adapter: DshAdapter;
  observer: RuntimeObserver;
  eventLedger: EventLedger;
  topologyEngine: TopologyEngine;
  dependencyResolver: DependencyResolver;
  storageAdapter: StorageAdapter;
  registry: CapabilityRegistry;
  awareness: CapabilityAwareness;
  learning: CapabilityLearning;
  factory: CapabilityFactory;
  orchestrator: SubagentOrchestrator;
  contextBridge: ContextMemoryBridge;
  mcpBridge: McpBridge;
  modelRouter: MultiModelRouter;
  ecosystemBridge: DshEcosystemBridge;
  discoveredSkills: SkillDiscoveryResult;
  knowledge: OrgKnowledgeSpace;
  experience: ExperienceStore;
  guard: LightGuard;
  organization: OrganizationInterface;
  sourceLedger: ExternalSourceLedger;
  workBatch: WorkBatchManager;
  sessionReport: SessionReportBuffer;
  effectiveSettings: Record<string, unknown>;
  algebra: CapabilityAlgebraExecutor;
  mountedMetaTools: string[];
  getInspectorSnapshot: () => InspectorSnapshot;
  recordResult: (res: Record<string, unknown>) => void;
  renderInspectorHtml: () => string;
  dispose: () => void;
}

export const name: 'gih-dsh';
export const inject: string[];

export declare function createGihRuntime(ctx: HostContext | null, config?: GihConfig, shared?: GihRuntime | null): GihRuntime;
export declare function apply(ctx: unknown, config?: GihConfig): Promise<void>;
export declare function createStandaloneHost(): StandaloneHost;
export declare function renderInspectorHtml(snapshot?: InspectorSnapshot): string;

export interface LocalProviderDefinition {
  name: string;
  version?: string;
  description?: string;
  domain?: string;
  source?: string;
  parameters: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  runtimeConstraints?: string[];
  examples?: Array<Record<string, unknown>>;
  execute: (args: Record<string, unknown>, exec?: unknown) => Promise<unknown> | unknown;
}

export interface CompositionCheckResult {
  ok: boolean;
  status?: 'compatible' | 'incompatible' | 'unknown';
  stage: string;
  code?: string;
  stepIndex?: number;
  from?: { key: string; provides: Record<string, string> } | null;
  to?: { tool: string; requires?: Record<string, string> };
  missing?: string[];
  unexpected?: string[];
  executed: false;
  proposalHash?: string;
  version?: string;
  externalInputSchema?: Record<string, unknown>;
  externalParameters?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  wires?: Array<Record<string, unknown>>;
  requiredPermissions?: string[];
  dependencyVersions?: Record<string, string>;
  memberContractHashes?: Record<string, string | null>;
  selectedReturnKeys?: string[];
  error?: string;
}

export declare function checkComposition(options: {
  name?: string | null;
  steps?: Array<Record<string, unknown>>;
  returnKeys?: string[] | null;
  legacyFullState?: boolean;
  registry: CapabilityRegistry;
  allowTrustedLocalScripts?: boolean;
}): CompositionCheckResult;

export declare function registerLocalProvider(ctx: unknown, toolDef: LocalProviderDefinition): () => void;

export type BootstrapMode = 'off' | 'single' | 'dual' | 'minimal' | 'full';

export interface AlgebraVerificationResult {
  ok: boolean;
  graphHash: string;
  callCount: number;
  pinnedContracts: Record<string, { version: string; contractHash: string }>;
  requiredPermissions: string[];
  permissionIntersection: string[];
  errors: Array<Record<string, unknown>>;
  warnings: Array<Record<string, unknown>>;
}

export declare function verifyAlgebraGraph(
  graph: Record<string, unknown>,
  registry: unknown,
  options?: { allowedPermissions?: Set<string> | null }
): AlgebraVerificationResult;

export declare class CapabilityAlgebraExecutor {
  constructor(options: {
    registry: unknown;
    invoker: (capabilityId: string, args: unknown, ctx?: unknown) => Promise<unknown>;
    maxSteps?: number;
  });
  getCheckpoint(id: string): Record<string, unknown> | null;
  execute(
    graph: Record<string, unknown>,
    input?: unknown,
    options?: { allowedPermissions?: Set<string> | null; resumeCheckpointId?: string | null; signal?: AbortSignal | null }
  ): Promise<Record<string, unknown>>;
}

export declare function validateCapabilityContract(toolDef: Record<string, unknown>): {
  ok: boolean;
  contractHash: string | null;
  errors: string[];
  warnings: string[];
};

export declare function checkHostCompatibility(
  pkgJson: Record<string, unknown>,
  targetDshVersion?: string
): { compatible: boolean; targetDshVersion: string; issues: string[] };

export declare function generatePluginScaffold(options: {
  name: string;
  targetDir: string;
  description?: string;
}): { ok: boolean; dir: string; toolName: string; files: string[] };

// === GIH-DSH v3.1 Additions ===
export type WorkMode = 'autonomous' | 'assisted' | 'guided';

export interface ResolvedWorkMode {
  workMode: WorkMode | 'dual' | 'off';
  effectiveBootstrapMode: 'off' | 'single' | 'dual' | 'minimal' | 'full';
  singleEntry: boolean;
  disabled: boolean;
  entryTools: string[];
  deferredTools: string[];
  promptPolicy: {
    level: 'none' | 'autonomous' | 'minimal' | 'guided';
    injectStartupNote: boolean;
    startupNote: string;
    allowDiagnosticHints: boolean;
    capDiscoverDescription: string;
    judgmentPrinciple: string;
  };
  skillPolicy: {
    registerSkills: boolean;
    neutralOnly: boolean;
  };
  source: string;
  explicitDisabledFlags: {
    enableProactiveHints: boolean;
    injectL0Overview: boolean;
    registerSkills: boolean;
    orientationOff: boolean;
  };
  legacyDualNotice: boolean;
  legacyEnableProactiveHintsNotice: boolean;
  invalidWorkMode: { valid: false; code: string; field: string; error: string } | null;
  resourcePreference: ResourcePreference;
  objectives: string[];
  preferenceLabel: string;
  orientationLabel: string;
  orientation: OrientationSetting;
  externalSuggestions: SuggestionToggle;
  advisorSuggestions: SuggestionToggle;
  diagnostics: DiagnosticsSetting;
  maxManagedConcurrent: number;
  warnings: string[];
}

export declare const WORK_MODE_VALUES: readonly WorkMode[];
export declare const WORK_MODE_COPY: Record<string, { capDiscoverDescription: string; preStepNote: string }>;
export declare const Config: unknown;
export declare function resolveMode(rawConfig?: Record<string, unknown>, options?: { defaultWorkMode?: WorkMode | null; strict?: boolean }): ResolvedWorkMode;
export declare function validateWorkMode(value: unknown): { valid: boolean; value?: WorkMode; code?: string; field?: string; error?: string };
export declare function buildDshConfigSchema(z: unknown): unknown;

export declare const ORG_ACTION_DESCRIPTORS: Record<string, {
  category: string;
  summary: string;
  required: string[];
  optional: string[];
  mutatesState: boolean;
  nextStepVisibility: string;
  errorCodes: string[];
  example: Record<string, unknown>;
}>;

export interface OrganizationPlanV2 {
  schemaVersion: 2;
  planId?: string;
  revision?: number;
  goal: {
    version?: number;
    source?: string;
    objective: string;
    constraints?: string[];
    acceptance?: string[];
  };
  roles: Array<{ id: string; duty?: string; binding?: string; modelHint?: string }>;
  relations?: Array<{ id?: string; relationId?: string; from: string; to: string; kind: string; scope?: string; when?: string; visibility?: string; stopWhen?: string }>;
  tasks?: Array<{ id: string; owner: string; output?: string; dependsOn?: string[]; goalVersion?: number; reviewState?: string; status?: string }>;
  limits?: { maxNewAgents?: number; maxReviewRounds?: number; maxDepth?: number };
  mechanisms?: string[];
  independence?: { requested?: string; observed?: string };
  dissents?: Array<Record<string, unknown>>;
}

export declare function findTaskDependencyCycle(tasks: Array<{ id: string; dependsOn?: string[] }>): string[] | null;
export declare function validateV2Plan(plan: OrganizationPlanV2, options?: { maxSubagentDepth?: number; hostCapabilities?: Record<string, unknown> | null }): { ok: boolean; errors: Array<Record<string, unknown>>; warnings: Array<Record<string, unknown>>; cyclePath: string[] | null };
export declare class OrganizationPlanManager {
  constructor(options?: { maxSubagentDepth?: number });
  sketchPlan(rawPlan: OrganizationPlanV2, options?: { opKey?: string | null; hostCapabilities?: Record<string, unknown> | null }): Record<string, unknown>;
  checkPlan(params?: { planId: string; revision?: number | null; hostCapabilities?: Record<string, unknown> | null }): Record<string, unknown>;
  activatePlan(params?: { planId: string; revision?: number | null; opKey?: string | null; hostCapabilities?: Record<string, unknown> | null }): Record<string, unknown>;
  revisePlan(params?: { planId: string; expectedRevision: number; changes?: Record<string, unknown>; reason?: string; opKey?: string | null; hostCapabilities?: Record<string, unknown> | null }): Record<string, unknown>;
  closePlan(params?: { planId: string; expectedRevision?: number | null; inFlightRuns?: Array<Record<string, unknown>> }): Record<string, unknown>;
}

export declare function probeHostCollaborationCapabilities(declaredToolNames?: Iterable<string>, options?: { teamEnabled?: boolean; delegationAllowed?: boolean }): Record<string, unknown>;
export declare class DshCollaborationBridge {
  constructor(options?: { parentSessionId?: string | null });
  prepareAssignment(params?: Record<string, unknown>): Record<string, unknown>;
  observeToolResult(params?: Record<string, unknown>): Record<string, unknown> | null;
  observeSubagentStart(info?: Record<string, unknown>): Record<string, unknown> | null;
  observeSubagentEnd(info?: Record<string, unknown>): Record<string, unknown> | null;
  registerNameResolution(agentName: string, childSessionId: string): void;
  bindAssignment(params?: Record<string, unknown>): Record<string, unknown>;
  recordResultDelivery(params?: Record<string, unknown>): Record<string, unknown>;
  recordVerificationAttestation(params?: Record<string, unknown>): Record<string, unknown>;
  compareDeliverables(params?: Record<string, unknown>): Record<string, unknown>;
  acceptDeliverable(params?: Record<string, unknown>): Record<string, unknown>;
  dispose(): void;
}

// ============================================================================
// v3.2 Independent Judgment & Host-Backed Review Session Exports
// ============================================================================

export const JUDGMENT_INDEPENDENCE_PRINCIPLE: string;
export const AUTONOMOUS_JUDGMENT_SUFFIX: string;
export function composeBriefJudgmentPrinciple(opts?: {
  includeJudgmentPrinciple?: boolean;
  alreadyInjectedInChannel?: boolean;
  promptsDisabled?: boolean;
}): string | null;

export interface BoundedReviewPayload {
  reviewId?: string;
  stance?: string;
  summary?: string;
  reasoning?: string;
  checkedScope?: string | string[] | Record<string, unknown>;
  evidenceRefs?: unknown[];
  dissentRef?: string;
  suggestedAction?: string;
  targetResultId?: string;
  total?: number;
  mode?: string;
  truncated?: boolean;
}

export function extractBoundedReviewPayload(
  lastAssistantMessage: unknown,
  maxBytes?: number,
): BoundedReviewPayload | null;

export const MAX_OPEN_REVIEWS: number;
export const MAX_JUDGMENTS_PER_REVIEW: number;
export const MAX_CORRELATION_CACHE_ENTRIES: number;
export const CORRELATION_CACHE_TTL_MS: number;
export const MAX_STRUCTURED_JUDGMENT_BYTES: number;
export const MAX_SESSION_BYTES: number;

export interface ReviewLimits {
  readonly MAX_OPEN_REVIEWS: number;
  readonly MAX_JUDGMENTS_PER_REVIEW: number;
  readonly MAX_CORRELATION_CACHE_ENTRIES: number;
  readonly CORRELATION_CACHE_TTL_MS: number;
  readonly MAX_STRUCTURED_JUDGMENT_BYTES: number;
  readonly MAX_SESSION_BYTES: number;
}

export const REVIEW_LIMITS: ReviewLimits;

export type ReviewTargetInput =
  | { kind: 'deliverable'; assignmentId: string; resultId: string }
  | { kind: 'experience'; experienceId: string; revision?: number }
  | { kind: 'plan'; planId: string; revision?: number };

export type ReviewStance = 'agree' | 'disagree' | 'refine' | 'uncertain' | 'abstain' | 'comment';
export type GuidanceVisibility = 'host_channel_attached' | 'disabled_by_config' | 'unconfirmed';

export interface PrepareReviewParams {
  target: ReviewTargetInput;
  focus?: string;
  scope?: string | string[];
  independenceDisclosure?: Record<string, unknown>;
  hostCapabilities?: Record<string, unknown> | null;
  includeJudgmentPrinciple?: boolean;
  channelAlreadyHasPrinciple?: boolean;
  promptsDisabled?: boolean;
  externalBackend?: boolean;
  opKey?: string | null;
}

export interface RecordJudgmentParams {
  reviewId: string;
  sourceType?: 'self_judgment' | 'parent_relay';
  stance?: ReviewStance;
  summary?: string;
  reasoning?: string;
  checkedScope?: string | string[] | null;
  evidenceRefs?: unknown[];
  dissentRef?: string | null;
  replyTo?: string | null;
  suggestedAction?: string | null;
  decision?: {
    choice: string;
    rationale?: string;
    acknowledgedDissentIds?: string[];
    decidedBy?: 'user' | 'lead';
  } | null;
  structured?: Record<string, unknown> | null;
  opKey?: string | null;
}

export interface ReviewActionResult {
  ok: boolean;
  code?: string;
  error?: string;
  reviewId?: string;
  revision?: number;
  state?: 'open' | 'closed';
  guidanceVisibility?: GuidanceVisibility;
  [key: string]: unknown;
}

export class ReviewSessionManager {
  constructor(opts?: {
    planManager?: unknown;
    collaboration?: unknown;
    experienceStore?: unknown;
    maxOpenReviews?: number;
    maxJudgmentsPerReview?: number;
    maxCorrelationCacheEntries?: number;
    correlationCacheTtlMs?: number;
    maxStructuredJudgmentBytes?: number;
    maxSessionBytes?: number;
    now?: () => number;
  });
  prepareReview(params: PrepareReviewParams): ReviewActionResult;
  recordJudgment(params: RecordJudgmentParams): ReviewActionResult;
  reviewStatus(params?: { reviewId?: string }): ReviewActionResult;
  closeReview(params: { reviewId: string; reason?: string; expectedRevision?: number | null; opKey?: string | null }): ReviewActionResult;
  forgetTarget(target: { kind: 'experience'; experienceId: string } | { kind: 'plan'; planId: string } | { kind: 'deliverable'; assignmentId: string; resultId?: string }): {
    ok: boolean;
    targetKey: string | null;
    removedReviews: number;
    removedCorrelations: number;
    hostHistoryBoundaryNote: string;
  };
  listReviews(): Array<{
    reviewId: string;
    state: 'open' | 'closed';
    targetKind: string;
    judgmentCount: number;
    dissentCount: number;
    createdAt: string;
    closedAt: string | null;
  }>;
  markRestartUnavailable(): void;
  shed(): { ok: boolean; clearedOpenReviews: number; subagentsStopped: number };
  dispose(): void;
}

// --- GIH-DSH v3.3 Additions ---

export type ResourcePreference = 'economy' | 'balanced' | 'time' | 'quality' | 'time_quality';
export type OrientationSetting = 'auto' | 'on' | 'off';
export type SuggestionToggle = 'off' | 'onDemand';
export type DiagnosticsSetting = 'off' | 'summary';
export type DiscoveryView = 'tools' | 'opportunities' | 'methods' | 'external';
export type PreferenceButtonAction = 'economy' | 'balanced' | 'time' | 'quality';

export declare const RESOURCE_PREFERENCE_VALUES: readonly ResourcePreference[];
export declare const RESOURCE_PREFERENCE_LABELS: Readonly<Record<ResourcePreference, string>>;
export declare const RESOURCE_PREFERENCE_LABELS_EN: Readonly<Record<ResourcePreference, string>>;
export declare const RESOURCE_PREFERENCE_ORIENTATION_LABELS: Readonly<Record<ResourcePreference, string>>;
export declare const ORIENTATION_VALUES: readonly OrientationSetting[];
export declare const EXTERNAL_SUGGESTIONS_VALUES: readonly SuggestionToggle[];
export declare const ADVISOR_SUGGESTIONS_VALUES: readonly SuggestionToggle[];
export declare const DIAGNOSTICS_VALUES: readonly DiagnosticsSetting[];
export declare const MAX_MANAGED_CONCURRENT_LIMITS: Readonly<{ min: number; max: number; default: number }>;
export declare const ORIENTATION_MAX_BYTES: Readonly<{ autonomous: number; assisted: number; guided: number; dual: number; off: number }>;
export declare const PREFERENCE_BUTTON_ACTIONS: readonly PreferenceButtonAction[];
export declare const PREFERENCE_NEXT_BY_CURRENT: Readonly<Record<ResourcePreference, Readonly<Record<PreferenceButtonAction, ResourcePreference>>>>;

export declare function nextResourcePreference(current: ResourcePreference, action: PreferenceButtonAction): ResourcePreference;
export declare function getPreferenceObjectives(pref: ResourcePreference): readonly string[];
export declare function resolveExplorationSettings(cfg?: Record<string, unknown>, opts?: { strict?: boolean }): Record<string, unknown>;
export declare function buildOrientationText(opts?: {
  workMode?: string;
  resourcePreference?: ResourcePreference;
  orientation?: OrientationSetting;
  judgmentPrinciple?: string;
  alreadyHasPrinciple?: boolean;
}): string;
export declare function createEffectiveSnapshot(
  rawConfig?: Record<string, unknown>,
  opts?: { configRevision?: number; capabilityRevision?: number; pendingReload?: boolean; strict?: boolean }
): Record<string, unknown>;
export declare function sanitizePublicUrl(rawUrl: string): {
  domain: string | null;
  publicPath: string | null;
  protocol?: string;
  sensitive: boolean;
  redacted: boolean;
};
export declare function inspectUntrustedWebText(text: string): {
  untrustedData: true;
  suspectedDirectiveInjection: boolean;
  safeExcerpt: string;
};
export declare function canonicalizeWriteTarget(rawTarget: string, opts?: { baseDir?: string }): {
  ok: boolean;
  canonical?: string;
  lower?: string;
  reason?: string;
};
export declare function writeTargetsOverlap(
  a: string | string[] | { ok: boolean; lower?: string },
  b: string | string[] | { ok: boolean; lower?: string },
  opts?: { baseDir?: string }
): boolean;

export interface ExternalSourceSummary {
  sourceId: string;
  toolName: string | null;
  contentKind: string;
  status: string;
  evidenceLevel: string;
  untrustedData: true;
  grantsPermission: false;
  verifiesClaim: false;
  suspectedDirectiveInjection: boolean;
  urlConfirmedByHost: boolean;
  domain: string | null;
  publicPath: string | null;
  redacted: boolean;
  contentDigest: string | null;
  conflictWith?: string;
  duplicate?: boolean;
  observedAt: number;
  expiresAt: number;
  stale: boolean;
}

export declare class ExternalSourceLedger {
  constructor(opts?: { agentId?: string | null; maxEntries?: number; ttlMs?: number });
  observeWebToolResult(params: {
    agentId?: string | null;
    toolName: string;
    args?: Record<string, unknown> | null;
    result?: unknown;
    isError?: boolean;
    errorCode?: string | null;
    callId?: string | null;
    now?: number;
  }): ExternalSourceSummary[];
  recordUnverifiedClaim(opts?: { label?: string | null; agentId?: string | null; now?: number }): ExternalSourceSummary;
  getSource(sourceId: string, opts?: { agentId?: string | null; now?: number }): ExternalSourceSummary | null;
  isVerifiedObservedSource(sourceId: string, opts?: { agentId?: string | null; now?: number }): boolean;
  listSources(opts?: { agentId?: string | null; includeStale?: boolean; includeExpired?: boolean; limit?: number; now?: number }): ExternalSourceSummary[];
  forgetSource(sourceId: string, opts?: { agentId?: string | null; reason?: string }): { forgotten: boolean; sourceId: string; code?: string };
  clear(): number;
}

export declare class ResourceAccount {
  constructor(opts?: {
    rootSessionId?: string | null;
    maxManagedConcurrent?: number;
    hostMaxConcurrent?: number | null;
    userMaxConcurrent?: number | null;
    hardBudgetLimit?: number | null;
    budgetMeasurable?: boolean;
  });
  getEffectiveConcurrencyCap(): number;
  getOccupancyCounts(now?: number): Record<string, number>;
  getSummary(now?: number): Record<string, unknown>;
  dispose(): void;
}

export declare class WorkBatchManager {
  constructor(opts?: {
    rootSessionId?: string | null;
    maxManagedConcurrent?: number;
    defaultPreference?: ResourcePreference;
    advisorSuggestions?: SuggestionToggle;
    account?: ResourceAccount | null;
  });
  previewBatch(params: Record<string, unknown>, ctx?: Record<string, unknown>): Record<string, unknown>;
  reserveBatch(params: Record<string, unknown>, ctx?: Record<string, unknown>): Record<string, unknown>;
  releaseBatch(params: Record<string, unknown>, opts?: { now?: number }): Record<string, unknown>;
  recordHostSubagentEvent(ev: Record<string, unknown>): Record<string, unknown> | null;
  getObservedOverlapEvents(opts?: { batchId?: string | null }): Array<Record<string, unknown>>;
  initQualificationWindow(opts?: { goal?: string; contract?: string; required?: string[] }): Record<string, unknown>;
  recordQualificationEvent(ev: Record<string, unknown>): Record<string, unknown> | null;
  computeQualifiedWindow(opts?: { goal?: string; contract?: string; complete?: boolean }): Record<string, unknown> | null;
  dispose(): void;
}

export declare class SessionReportBuffer {
  constructor(opts?: { sessionId?: string | null; agentId?: string | null; diagnostics?: DiagnosticsSetting; maxEvents?: number });
  bindSession(sessionId?: string | null, agentId?: string | null): void;
  record(ev: Record<string, unknown>): Record<string, unknown> | null;
  getReport(opts?: Record<string, unknown>): Record<string, unknown>;
  dispose(): void;
}

export declare class MethodCatalog {
  constructor(opts?: { methodsPath?: string });
  search(query?: string, opts?: { limit?: number; offset?: number }): {
    matchQuality: 'exact' | 'strong' | 'partial' | 'none';
    totalMatched: number;
    returned: number;
    items: Array<Record<string, unknown>>;
  };
}

export declare const RUNTIME_INTEGRATION_VALUES: readonly ('off' | 'observe' | 'protect')[];
export declare const RUNTIME_HINTS_VALUES: readonly ('auto' | 'off')[];
export declare const PROJECT_MEMORY_VALUES: readonly ('off' | 'project')[];
export declare const LOCAL_TRACE_VALUES: readonly ('off' | 'session')[];
export declare const TOOL_NAMING_VALUES: readonly ('auto' | 'prefixed')[];
export declare const PEER_EXTENSION_VERSION: 'gih.peer.v1';
export declare const DIAGNOSTICS_VERSION: number;
export declare const MAX_TRACE_ENTRIES: number;
export declare const MAX_RUNTIME_HINT_BYTES: number;
export declare const MAX_PROACTIVE_HINTS_PER_TASK: number;
export declare const SAME_KIND_COOLDOWN_STEPS: number;
export declare const PROJECT_MEMORY_DOMAIN_NAME: string;
export declare const PROJECT_MEMORY_MAX_ENTRIES: number;
export declare const PROJECT_MEMORY_TTL_MS: number;

export declare function validateRuntimeIntegration(value: unknown): { valid: boolean; value?: 'off' | 'observe' | 'protect'; error?: string };
export declare function validateRuntimeHints(value: unknown): { valid: boolean; value?: 'auto' | 'off'; error?: string };
export declare function validateProjectMemory(value: unknown): { valid: boolean; value?: 'off' | 'project'; error?: string };
export declare function validateLocalTrace(value: unknown): { valid: boolean; value?: 'off' | 'session'; error?: string };
export declare function validateToolNaming(value: unknown): { valid: boolean; value?: 'auto' | 'prefixed'; error?: string };
export declare function parsePeerMetadata(raw: unknown): { ok: boolean; metadata?: Record<string, unknown>; code?: string; error?: string };
export declare function registerPeerMetadataAdapter(ctx: unknown, descriptor: Record<string, unknown>): Record<string, unknown>;
export declare function attachPeerMetadataHost(ctx: unknown, host: Record<string, unknown>): () => void;
export declare function buildToolNameMap(opts?: Record<string, unknown>): Record<string, unknown>;
export declare function snapshotScopeToolNames(ctx: unknown, scope?: unknown): Set<string>;
export declare function isNativeSubagentTool(def: unknown, name?: string): boolean;
export declare function classifyNativeFsMutationTool(def: unknown, name?: string): 'write' | 'edit' | 'apply_patch' | null;
export declare function probeHostRuntimeCapabilities(ctx: unknown, agent?: unknown, opts?: Record<string, unknown>): Record<string, unknown>;
export declare function isValidDshChildName(name: string): boolean;
export declare function allocateDshChildName(taskId: string, takenNames?: Set<string>, prefix?: string): string;
export declare function normalizeTargetKey(rawPath: string, opts?: { cwd?: string }): { ok: boolean; canonical?: string; lower?: string; code?: string };
export declare function targetKeysOverlap(a: unknown, b: unknown): boolean;
export declare function extractRawFileTargets(fsKind: string, args: unknown): Promise<Record<string, unknown>>;
export declare function extractRawFileTargetsSync(fsKind: string, args: unknown): Record<string, unknown>;
export declare function resolveFileTargets(rawTargets: unknown[], opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
export declare function buildProjectMemoryDomainSpec(): Record<string, unknown>;
export declare function validateMetaRecord(value: unknown): { ok: boolean; data?: Record<string, unknown>; error?: string };
export declare function validateFactRecord(value: unknown): { ok: boolean; data?: Record<string, unknown>; error?: string };
export declare function formatHumanStatus(snap: Record<string, unknown>): string;

export declare class NativeCorrelationManager {
  constructor(opts?: { pluginEpoch?: number });
  getStats(rootId?: string): Record<string, number>;
  dispose(): void;
}
export declare class RuntimeAdmissionController {
  constructor(opts?: Record<string, unknown>);
  dispose(): void;
}
export declare class RuntimeSignalTracker {
  constructor(opts?: Record<string, unknown>);
  render(agentId?: string): string;
  dispose(): void;
}
export declare class ProjectMemoryStore {
  constructor(opts?: { mode?: 'off' | 'project'; storageDomain?: unknown });
  getStatusString(): string;
  close(): Promise<void>;
}
export declare class RuntimeStatusTracker {
  constructor(opts?: { enabled?: boolean; maxEntries?: number });
  buildSnapshot(opts?: Record<string, unknown>): Record<string, unknown>;
  dispose(): void;
}

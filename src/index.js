/**
 * GIH-DSH. apply() is the actual Cordis entry. createGihRuntime() builds local state.
 * Mounts cleanly into DeepSeek Harness via `dsh.bundle` + `cordis.patch.yml`
 * with zero modifications to DSH core source.
 */

import { mountOptionalTools, registerLocalProvider } from './local-tools.js';
import { checkComposition } from './composition-checker.js';
import { CapabilityAlgebraExecutor, verifyAlgebraGraph } from './capability-algebra.js';
import { validateCapabilityContract, checkHostCompatibility, generatePluginScaffold } from './sdk.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalize } from './canonicalize.js';
import { DshAdapter, createStandaloneHost } from './dsh-adapter.js';
import { CapabilityRegistry } from './capability-registry.js';
import { CapabilityAwareness } from './capability-awareness.js';
import { CapabilityLearning } from './capability-learning.js';
import { CapabilityFactory } from './capability-factory.js';
import { SubagentOrchestrator } from './subagent-orchestrator.js';
import { ContextMemoryBridge } from './context-memory-bridge.js';
import { RuntimeObserver } from './runtime-observer.js';
import { OrgKnowledgeSpace } from './org-knowledge.js';
import { ExperienceStore } from './experience-store.js';
import { LightGuard } from './light-guard.js';
import { OrganizationInterface, ORG_ACTION_DESCRIPTORS } from './organization-interface.js';
import { resolveMode, createEffectiveSnapshot, validateWorkMode, WORK_MODE_VALUES, WORK_MODE_COPY, buildDshConfigSchema, DEFAULT_MAX_COMPOSITE_OUTPUT_BYTES, JUDGMENT_INDEPENDENCE_PRINCIPLE, AUTONOMOUS_JUDGMENT_SUFFIX, composeBriefJudgmentPrinciple } from './work-mode.js';
import {
  RESOURCE_PREFERENCE_VALUES,
  RESOURCE_PREFERENCE_LABELS,
  RESOURCE_PREFERENCE_LABELS_EN,
  RESOURCE_PREFERENCE_ORIENTATION_LABELS,
  RESOURCE_PREFERENCE_OBJECTIVES,
  ORIENTATION_VALUES,
  EXTERNAL_SUGGESTIONS_VALUES,
  ADVISOR_SUGGESTIONS_VALUES,
  DIAGNOSTICS_VALUES,
  RUNTIME_INTEGRATION_VALUES,
  RUNTIME_HINTS_VALUES,
  PROJECT_MEMORY_VALUES,
  LOCAL_TRACE_VALUES,
  TOOL_NAMING_VALUES,
  MAX_MANAGED_CONCURRENT_LIMITS,
  ORIENTATION_MAX_BYTES,
  PREFERENCE_BUTTON_ACTIONS,
  PREFERENCE_NEXT_BY_CURRENT,
  validateResourcePreference,
  validateOrientation,
  validateExternalSuggestions,
  validateAdvisorSuggestions,
  validateDiagnostics,
  validateRuntimeIntegration,
  validateRuntimeHints,
  validateProjectMemory,
  validateLocalTrace,
  validateToolNaming,
  validateMaxManagedConcurrent,
  nextResourcePreference,
  getPreferenceObjectives,
  resolveExplorationSettings,
  buildOrientationText,
} from './exploration-policy.js';
import { analyzeQuery, buildDocumentProfile, evaluateCandidateMatch } from './relevance.js';
import { MethodCatalog, buildOpportunityCards, buildExternalDiscoveryView } from './resource-discovery.js';
import { ExternalSourceLedger, DSH_WEB_TOOLS, sanitizePublicUrl, inspectUntrustedWebText, probeHostWebCapabilities } from './resource-sources.js';
import { ResourceAccount, UNIT_STATES, canonicalizeWriteTarget, writeTargetsOverlap } from './resource-account.js';
import { WorkBatchManager } from './work-batch.js';
import { SessionReportBuffer, MAX_SESSION_REPORT_EVENTS, makeOpaqueAlias } from './session-report.js';
import {
  PEER_EXTENSION_VERSION,
  attachPeerMetadataHost,
  buildToolNameMap,
  classifyNativeFsMutationTool,
  isNativeSubagentTool,
  parsePeerMetadata,
  probeHostRuntimeCapabilities,
  registerPeerMetadataAdapter,
  snapshotScopeToolNames,
} from './runtime/host-bindings.js';
import { NativeCorrelationManager, allocateDshChildName, isValidDshChildName } from './runtime/correlation.js';
import { extractRawFileTargets, extractRawFileTargetsSync, normalizeTargetKey, resolveFileTargets, targetKeysOverlap } from './runtime/file-targets.js';
import { RuntimeAdmissionController } from './runtime/admission.js';
import { RuntimeSignalTracker, MAX_RUNTIME_HINT_BYTES, MAX_PROACTIVE_HINTS_PER_TASK, SAME_KIND_COOLDOWN_STEPS } from './runtime/signals.js';
import { ProjectMemoryStore, PROJECT_MEMORY_DOMAIN_NAME, PROJECT_MEMORY_MAX_ENTRIES, PROJECT_MEMORY_TTL_MS, buildProjectMemoryDomainSpec, validateFactRecord, validateMetaRecord } from './runtime/project-memory.js';
import { RuntimeStatusTracker, DIAGNOSTICS_VERSION, MAX_TRACE_ENTRIES, formatHumanStatus } from './runtime/status.js';
import { OrganizationPlanManager, validateV2Plan, findTaskDependencyCycle } from './organization-plan.js';
import {
  ReviewSessionManager,
  MAX_OPEN_REVIEWS,
  MAX_JUDGMENTS_PER_REVIEW,
  MAX_CORRELATION_CACHE_ENTRIES,
  CORRELATION_CACHE_TTL_MS,
  MAX_STRUCTURED_JUDGMENT_BYTES,
  MAX_SESSION_BYTES,
  REVIEW_LIMITS,
} from './review-session.js';
import { DshCollaborationBridge, probeHostCollaborationCapabilities , extractBoundedReviewPayload } from "./dsh-collaboration.js";
import { EventLedger } from './event-ledger.js';
import { TopologyEngine } from './topology-engine.js';
import { DependencyResolver } from './dependency-resolver.js';
import { StorageAdapter } from './storage-adapter.js';
import { McpBridge } from '../integrations/mcp/mcp-bridge.js';
import { McpRpcClient } from '../integrations/mcp/mcp-rpc-client.js';
import { MultiModelRouter } from '../integrations/multi-model/model-router.js';
import { DshEcosystemBridge } from '../integrations/dsh-ecosystem/ecosystem-bridge.js';
import { buildInspectorSnapshot, renderInspectorHtml } from '../client/inspector-renderer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..');

function safePreview(value, maxLen = 300) {
  if (value === undefined) return '';
  try {
    const serialized = JSON.stringify(value);
    return (serialized ?? '').slice(0, maxLen);
  } catch {
    return String(value).slice(0, maxLen);
  }
}

export const name = 'gih-dsh';
export const inject = ['tools'];

let _schemastery = null;
try {
  const mod = await import('@deepseek-ai/schemastery');
  _schemastery = mod.default ?? mod;
} catch {
  _schemastery = null;
}
export const Config = _schemastery ? buildDshConfigSchema(_schemastery) : undefined;

function computeInputDigest(args) {
  if (args === undefined || args === null) return null;
  try {
    return createHash('sha256').update(JSON.stringify(canonicalize(args))).digest('hex').slice(0, 24);
  } catch {
    return null;
  }
}

function extractSafeMetrics(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(value)) {
    if (count >= 16) break;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
      count += 1;
    } else if (typeof v === 'boolean') {
      out[k] = v;
      count += 1;
    } else if (Array.isArray(v)) {
      out[`${k}_length`] = v.length;
      count += 1;
    }
  }
  return count > 0 ? out : null;
}

export function createGihRuntime(ctx, config = {}, shared = null) {
  const {
    catalogPath = join(ROOT_DIR, 'catalogs', 'open-capabilities.json'),
    modelCatalogPath = join(ROOT_DIR, 'catalogs', 'model-capabilities.json'),
    knowledgeDir = join(ROOT_DIR, 'knowledge'),
    skillsDir = join(ROOT_DIR, 'skills'),
    experienceStoragePath = null,
    ledgerStoragePath = null,
    storageBaseDir = null,
    enableProactiveHints = false,
    injectL0Overview = true,
    guardMode = 'balanced',
    allowTrustedLocalScripts = false,
    recordPayloads = false,
    maxSteps = 120,
    maxSubagentDepth = 3,
    maxActiveTools = 24,
    ephemeralTimeoutMs = 5000,
    maxContextTokens = 128000,
    maxCompositeOutputBytes = DEFAULT_MAX_COMPOSITE_OUTPUT_BYTES,
    localProviders = [],
    lazyBootstrap = false,
    sharedResourceAccount = null,
    hostMaxConcurrent = null,
  } = config;

  const adapter = new DshAdapter(ctx);
  const observer = new RuntimeObserver();
  const eventLedger = new EventLedger({ storagePath: ledgerStoragePath });
  const topologyEngine = new TopologyEngine();
  const storageAdapter = new StorageAdapter({ ctx, baseDir: storageBaseDir });

  const registry = new CapabilityRegistry({ lazyCatalogPath: (!shared && lazyBootstrap) ? catalogPath : null });
  if (shared) {
    for (const entry of shared.registry.list()) {
      if (entry.binding === 'reference') registry.register(entry);
    }
  } else if (!lazyBootstrap) {
    registry.loadCatalogFile(catalogPath);
  }

  const dependencyResolver = new DependencyResolver({ registry });
  const awareness = new CapabilityAwareness(registry, { enableProactiveHints });
  const knowledge = shared?.knowledge ?? new OrgKnowledgeSpace({ lazyDir: (!shared && lazyBootstrap) ? knowledgeDir : null });
  if (!shared && !lazyBootstrap) knowledge.loadDirectory(knowledgeDir);
  const getDisciplineCount = () => (knowledge._loaded ? knowledge.validate().coveredDisciplines.length : 9);

  const experience = new ExperienceStore({ storagePath: experienceStoragePath });
  const learning = new CapabilityLearning({ registry, awareness, experience });
  const guard = new LightGuard({
    mode: guardMode,
    maxSteps,
    maxSubagentDepth,
    maxActiveTools,
    ephemeralTimeoutMs,
  });

  const factory = new CapabilityFactory({
    adapter,
    registry,
    guard,
    allowTrustedLocalScripts,
    maxCompositeOutputBytes,
  });
  const orchestrator = new SubagentOrchestrator({ guard, observer });
  const contextBridge = new ContextMemoryBridge({
    maxContextTokens,
    compactionHandler: ctx?.compaction?.compactNow ? () => ctx.compaction.compactNow(ctx.currentAgent) : null,
  });

  const mcpBridge = new McpBridge();
  const modelRouter = new MultiModelRouter({ catalogPath: modelCatalogPath });
  const ecosystemBridge = new DshEcosystemBridge();
  const discoveredSkills = shared?.discoveredSkills ?? ecosystemBridge.discoverLocalSkills(skillsDir);

  const hostExecutor = async (toolName, args, exec) => {
    if (ctx?.tools?.execute) {
      return ctx.tools.execute(toolName, args, { signal: exec?.signal });
    }
    throw new Error(`Host executor unavailable for '${toolName}'.`);
  };

  const algebra = new CapabilityAlgebraExecutor({
    registry,
    invoker: async (toolName, args, exec) => {
      const dyn = adapter.dynamicTools.get(toolName);
      if (dyn) return dyn.execute(args, exec);
      return hostExecutor(toolName, args, exec);
    },
  });

  const resolvedMode = createEffectiveSnapshot(config, { strict: false });
  const sourceLedger = new ExternalSourceLedger();
  const workBatch = new WorkBatchManager({
    maxManagedConcurrent: resolvedMode.maxManagedConcurrent ?? MAX_MANAGED_CONCURRENT_LIMITS.default,
    defaultPreference: resolvedMode.resourcePreference ?? 'balanced',
    advisorSuggestions: resolvedMode.advisorSuggestions ?? 'onDemand',
    account: sharedResourceAccount ?? null,
  });
  if (!sharedResourceAccount && Number.isInteger(hostMaxConcurrent)) {
    workBatch.account.updateEffectiveCap({ hostMaxConcurrent });
  }
  const sessionReport = new SessionReportBuffer({
    diagnostics: resolvedMode.diagnostics ?? 'summary',
  });

  const organization = new OrganizationInterface({
    adapter,
    registry,
    awareness,
    learning,
    factory,
    orchestrator,
    contextBridge,
    knowledge,
    experience,
    guard,
    observer,
    topologyEngine,
    dependencyResolver,
    modelRouter,
    eventLedger,
    hostExecutor,
    sourceLedger,
    workBatch,
    sessionReport,
    effectiveSettings: resolvedMode,
  });

  const mountedMetaTools = organization.mountMetaTools({ single: resolvedMode.singleEntry, workMode: resolvedMode.workMode });
  mountOptionalTools(adapter, registry, localProviders);

  let l0Injected = false;
  adapter.onPreStep(async (payload, next) => {
    const decision = await next();
    if (!decision || decision.kind === 'reject' || decision.kind === 'deny') return decision;
    adapter.advanceStep();
    const messages = [...(decision.messages ?? [])];
    contextBridge.updateUsage(messages);

    const alreadyHasCatalog = messages.some((m) => m?.source?.kind === 'gih-dsh' && m?.source?.form === 'catalog');
    if (injectL0Overview && !l0Injected && !alreadyHasCatalog && resolvedMode.promptPolicy.injectStartupNote && resolvedMode.promptPolicy.startupNote) {
      const note = resolvedMode.promptPolicy.startupNote;
      messages.unshift({
        role: 'user',
        source: { kind: 'gih-dsh', form: 'catalog' },
        content: `<system-reminder>\n${note}\n</system-reminder>`,
      });
      l0Injected = true;
      sessionReport.record({
        step: adapter.stepCounter,
        kind: 'orientation',
        source: 'gih-dsh',
        outcome: 'emitted',
        evidenceLevel: 'runtime_loaded',
      });
    }

    if (enableProactiveHints && payload?.userText) {
      const hint = awareness.suggestForContext(payload.userText);
      if (hint) {
        messages.push({
          role: 'user',
          content: `<system-reminder>\n${hint.note}\n${hint.candidates.join('\n')}\n</system-reminder>`,
        });
      }
    }

    return { ...decision, messages };
  });

  adapter.onPreExecute(async (execution, next) => {
    const check = guard.checkToolExecution({
      name: execution.name,
      args: execution.args,
      registry,
      depth: execution.depth ?? 0,
    });
    if (check.kind !== 'allow') {
      observer.recordEvent('guard/blocked', { tool: execution.name, reason: check.reason });
      eventLedger.append({
        type: 'guard/blocked',
        actor: 'light-guard',
        payload: { tool: execution.name, reason: check.reason },
      });
      return check;
    }
    return next();
  });

  const recordResult = (res) => {
    const cap = registry.get(res.name);
    const delivered = res.delivered !== false;
    const executionOk = Boolean(res.ok);
    const isNative = cap?.binding === 'native';

    // Separate delivery, execution outcome, and business outcome.
    // Never interpret arbitrary native tool fields like `found: false` as execution failure.
    let businessOk;
    if (!executionOk) {
      businessOk = false;
    } else if (isNative) {
      businessOk = 'unknown';
    } else if (res.value && typeof res.value === 'object' && typeof res.value.ok === 'boolean') {
      businessOk = res.value.ok;
    } else {
      businessOk = 'unknown';
    }

    const ok = executionOk && businessOk !== false;
    const durationMs = res.durationMs ?? 0;
    observer.recordToolCall({ name: res.name, ok, durationMs });

    const diag = res.diagnostic ?? null;
    const valFail = !isNative && res.value && typeof res.value === 'object' && res.value.ok === false ? res.value : null;
    const stage = diag?.stage ?? valFail?.stage ?? (!executionOk ? 'execute' : null);
    const code = diag?.code ?? valFail?.code ?? (!executionOk ? 'EXECUTION_ERROR' : null);
    const stepIndex = Number.isInteger(diag?.stepIndex)
      ? diag.stepIndex
      : (Number.isInteger(valFail?.stepIndex) ? valFail.stepIndex : null);
    const fieldPath = diag?.fieldPath ?? valFail?.fieldPath ?? valFail?.missing?.[0] ?? valFail?.unexpected?.[0] ?? null;
    const expectedType = diag?.expectedType ?? valFail?.expectedType ?? null;
    const actualType = diag?.actualType ?? valFail?.actualType ?? null;
    const retryable = typeof diag?.retryable === 'boolean'
      ? diag.retryable
      : (typeof valFail?.retryable === 'boolean' ? valFail.retryable : null);
    let executed;
    if (!isNative && (res.name === 'cap_dry_run' || (cap?.kind === 'gih-meta' && res.value?.executed === false))) {
      executed = false;
    } else if (typeof diag?.executed === 'boolean') {
      executed = diag.executed;
    } else if (typeof valFail?.executed === 'boolean') {
      executed = valFail.executed;
    } else {
      executed = executionOk || stage === 'execute';
    }
    const proposalHash = diag?.proposalHash ?? valFail?.proposalHash ?? null;

    eventLedger.append({
      type: 'tool/result',
      actor: res.name,
      correlationId: res.parentTraceId ?? res.traceId ?? null,
      payload: { ok, delivered, execution_ok: executionOk, business_ok: businessOk, code, stage, durationMs },
    });

    experience.recordTrace({
      traceId: res.traceId ?? null,
      parentTraceId: res.parentTraceId ?? null,
      capabilityId: res.name,
      version: cap?.version ?? 'unknown',
      contractHash: cap?.contract_hash ?? null,
      action: recordPayloads === true ? safePreview(res.args ?? {}) : 'call',
      observedResult: recordPayloads === true ? safePreview(res.value) : (ok ? 'completed' : 'failed'),
      args: res.args,
      inputDigest: computeInputDigest(res.args),
      resultSummary: extractSafeMetrics(res.value),
      ok,
      delivered,
      executionOk,
      businessOk,
      stage,
      code,
      stepIndex,
      fieldPath,
      expectedType,
      actualType,
      retryable,
      executed,
      proposalHash,
    });
  };
  adapter.onToolResult(recordResult);

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    awareness.dispose();
    organization.dispose();
    adapter.dispose();
  };

  if (ctx?.effect) {
    ctx.effect(() => dispose);
  }

  const getInspectorSnapshot = () => ({
    totalCapabilities: registry.entries.size,
    domainCount: registry.getDomainsSummary().length,
    knowledgeEntries: knowledge.entries.size,
    disciplineCount: getDisciplineCount(),
    skillsCount: discoveredSkills.skills.length,
    activeTools: [...organization.topology.activeTools],
    ephemeralTools: factory.listEphemeral(),
    nodeCount: organization.topology.nodes.size,
    blackboardCount: orchestrator.blackboardRead().count,
    ledgerEvents: eventLedger.size,
    guard: guard.getStatus(),
    observer: observer.getSnapshot(),
  });

  return {
    adapter,
    observer,
    eventLedger,
    topologyEngine,
    dependencyResolver,
    storageAdapter,
    registry,
    awareness,
    learning,
    factory,
    orchestrator,
    contextBridge,
    mcpBridge,
    modelRouter,
    ecosystemBridge,
    discoveredSkills,
    knowledge,
    experience,
    guard,
    organization,
    sourceLedger,
    workBatch,
    sessionReport,
    effectiveSettings: resolvedMode,
    algebra,
    mountedMetaTools,
    getInspectorSnapshot,
    recordResult,
    renderInspectorHtml: () => renderInspectorHtml(buildInspectorSnapshot({
      registry,
      organization,
      factory,
      contextBridge,
      experience,
      guard,
    })),
    dispose,
  };
}

export async function apply(ctx, config = {}) {
  const { mountDsh } = await import('./dsh-plugin.js');
  await mountDsh(ctx, config, createGihRuntime);
}

export {
  DshAdapter,
  createStandaloneHost,
  CapabilityRegistry,
  CapabilityAwareness,
  CapabilityLearning,
  CapabilityFactory,
  SubagentOrchestrator,
  ContextMemoryBridge,
  RuntimeObserver,
  OrgKnowledgeSpace,
  ExperienceStore,
  LightGuard,
  OrganizationInterface,
  EventLedger,
  TopologyEngine,
  DependencyResolver,
  StorageAdapter,
  McpBridge,
  McpRpcClient,
  MultiModelRouter,
  DshEcosystemBridge,
  renderInspectorHtml,
  checkComposition,
  registerLocalProvider,
  resolveMode,
  createEffectiveSnapshot,
  validateWorkMode,
  RESOURCE_PREFERENCE_VALUES,
  RESOURCE_PREFERENCE_LABELS,
  RESOURCE_PREFERENCE_LABELS_EN,
  RESOURCE_PREFERENCE_ORIENTATION_LABELS,
  RESOURCE_PREFERENCE_OBJECTIVES,
  ORIENTATION_VALUES,
  EXTERNAL_SUGGESTIONS_VALUES,
  ADVISOR_SUGGESTIONS_VALUES,
  DIAGNOSTICS_VALUES,
  RUNTIME_INTEGRATION_VALUES,
  RUNTIME_HINTS_VALUES,
  PROJECT_MEMORY_VALUES,
  LOCAL_TRACE_VALUES,
  TOOL_NAMING_VALUES,
  MAX_MANAGED_CONCURRENT_LIMITS,
  ORIENTATION_MAX_BYTES,
  PREFERENCE_BUTTON_ACTIONS,
  PREFERENCE_NEXT_BY_CURRENT,
  validateResourcePreference,
  validateOrientation,
  validateExternalSuggestions,
  validateAdvisorSuggestions,
  validateDiagnostics,
  validateRuntimeIntegration,
  validateRuntimeHints,
  validateProjectMemory,
  validateLocalTrace,
  validateToolNaming,
  validateMaxManagedConcurrent,
  nextResourcePreference,
  getPreferenceObjectives,
  resolveExplorationSettings,
  buildOrientationText,
  analyzeQuery,
  buildDocumentProfile,
  evaluateCandidateMatch,
  MethodCatalog,
  buildOpportunityCards,
  buildExternalDiscoveryView,
  ExternalSourceLedger,
  DSH_WEB_TOOLS,
  sanitizePublicUrl,
  inspectUntrustedWebText,
  probeHostWebCapabilities,
  ResourceAccount,
  UNIT_STATES,
  canonicalizeWriteTarget,
  writeTargetsOverlap,
  WorkBatchManager,
  SessionReportBuffer,
  MAX_SESSION_REPORT_EVENTS,
  makeOpaqueAlias,
  PEER_EXTENSION_VERSION,
  attachPeerMetadataHost,
  buildToolNameMap,
  classifyNativeFsMutationTool,
  isNativeSubagentTool,
  parsePeerMetadata,
  probeHostRuntimeCapabilities,
  registerPeerMetadataAdapter,
  snapshotScopeToolNames,
  NativeCorrelationManager,
  allocateDshChildName,
  isValidDshChildName,
  extractRawFileTargets,
  extractRawFileTargetsSync,
  normalizeTargetKey,
  resolveFileTargets,
  targetKeysOverlap,
  RuntimeAdmissionController,
  RuntimeSignalTracker,
  MAX_RUNTIME_HINT_BYTES,
  MAX_PROACTIVE_HINTS_PER_TASK,
  SAME_KIND_COOLDOWN_STEPS,
  ProjectMemoryStore,
  PROJECT_MEMORY_DOMAIN_NAME,
  PROJECT_MEMORY_MAX_ENTRIES,
  PROJECT_MEMORY_TTL_MS,
  buildProjectMemoryDomainSpec,
  validateFactRecord,
  validateMetaRecord,
  RuntimeStatusTracker,
  DIAGNOSTICS_VERSION,
  MAX_TRACE_ENTRIES,
  formatHumanStatus,
  WORK_MODE_VALUES,
  WORK_MODE_COPY,
  JUDGMENT_INDEPENDENCE_PRINCIPLE,
  AUTONOMOUS_JUDGMENT_SUFFIX,
  composeBriefJudgmentPrinciple,
  buildDshConfigSchema,
  ORG_ACTION_DESCRIPTORS,
  OrganizationPlanManager,
  validateV2Plan,
  findTaskDependencyCycle,
  DshCollaborationBridge,
  ReviewSessionManager,
  MAX_OPEN_REVIEWS,
  MAX_JUDGMENTS_PER_REVIEW,
  MAX_CORRELATION_CACHE_ENTRIES,
  CORRELATION_CACHE_TTL_MS,
  MAX_STRUCTURED_JUDGMENT_BYTES,
  MAX_SESSION_BYTES,
  REVIEW_LIMITS,
  probeHostCollaborationCapabilities,
  extractBoundedReviewPayload,
};

export {
  CapabilityAlgebraExecutor,
  verifyAlgebraGraph,
  validateCapabilityContract,
  checkHostCompatibility,
  generatePluginScaffold,
};

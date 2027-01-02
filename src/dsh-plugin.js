/**
 * DSH 0.3.0-rc.5 / 0.4.0-rc.2 boundary (GIH-DSH v3.1). Only this entrypoint requires DSH.
 * Share definitions, never mutable memory, tools, budgets or experience across Agents.
 * Supports per-Agent live workMode binding (autonomous/assisted/guided + legacy modes),
 * zero forced startup workflows, and bounded DSH native collaboration observation.
 */
import { defineTool, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { attachLocalProviderHost, optionalTools, registerOptionalTool, wrapLocalTool } from './local-tools.js';
import { ALL_META_TOOLS, createEffectiveSnapshot, unwrapConfig, WORK_MODE_COPY, JUDGMENT_INDEPENDENCE_PRINCIPLE } from './work-mode.js';
import { buildOrientationText } from './exploration-policy.js';
import { DSH_WEB_TOOLS } from './resource-sources.js';
import { DSH_COLLAB_TOOLS, probeHostCollaborationCapabilities } from './dsh-collaboration.js';
import {
  attachPeerMetadataHost,
  buildToolNameMap,
  classifyNativeFsMutationTool,
  detectHostVersion,
  isNativeSubagentTool,
  parsePeerMetadata,
  probeHostRuntimeCapabilities,
  snapshotScopeToolNames,
} from './runtime/host-bindings.js';
import { NativeCorrelationManager } from './runtime/correlation.js';
import { RuntimeAdmissionController } from './runtime/admission.js';
import { RuntimeSignalTracker } from './runtime/signals.js';
import { ProjectMemoryStore } from './runtime/project-memory.js';
import { RuntimeStatusTracker, formatHumanStatus } from './runtime/status.js';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const PLUGIN_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

function extractSchemaDiagnostic(errorMessage) {
  if (typeof errorMessage !== 'string') return null;
  const missingMatch = errorMessage.match(/missing required property "([^"]+)"/i);
  if (missingMatch) {
    return {
      stage: 'schema_only',
      code: 'SCHEMA_INVALID',
      fieldPath: missingMatch[1].slice(0, 120),
      expectedType: 'required',
      actualType: 'undefined',
      retryable: true,
      executed: false,
    };
  }
  const extraMatch = errorMessage.match(/"([^"]+)" is not a declared property/i);
  if (extraMatch) {
    return {
      stage: 'schema_only',
      code: 'SCHEMA_INVALID',
      fieldPath: extraMatch[1].slice(0, 120),
      expectedType: 'none',
      actualType: 'unexpected',
      retryable: true,
      executed: false,
    };
  }
  if (/invalid arguments/i.test(errorMessage)) {
    return {
      stage: 'schema_only',
      code: 'SCHEMA_INVALID',
      retryable: true,
      executed: false,
    };
  }
  return null;
}

const HOST_SYNC_META_TOOLS = new Set(['cap_discover', 'cap_inspect', 'cap_dry_run', 'cap_create', 'org_manage']);

export async function mountDsh(ctx, rawConfig, createRuntime) {
  const getSvc = (name) => (typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]);
  const plainInitial = unwrapConfig(rawConfig);
  if (plainInitial.experienceStoragePath || plainInitial.ledgerStoragePath || plainInitial.storageBaseDir) {
    throw new Error('Shared paths are unsupported in multi-Agent mode. Use a per-Agent storage backend.');
  }
  if (plainInitial.allowTrustedLocalScripts || plainInitial.recordPayloads) {
    throw new Error('Trusted fixture flags are not available to the DSH plugin.');
  }
  if (
    plainInitial.bootstrapMode !== undefined &&
    !['off', 'single', 'dual', 'minimal', 'full'].includes(plainInitial.bootstrapMode)
  ) {
    throw new RangeError(
      `Invalid bootstrapMode '${plainInitial.bootstrapMode}'. Expected off | single | dual | minimal | full.`
    );
  }
  const initialMode = createEffectiveSnapshot(rawConfig, { strict: true });
  if (initialMode.disabled) {
    return;
  }

  const sessions = new WeakMap();
  const agentModes = new WeakMap();
  const activeAgents = new Set();
  const firstSteps = new WeakMap();
  const compiled = new WeakMap();
  const owned = new WeakSet();
  const times = new Map();
  const traceTokens = new Map();
  const parentTraceByCallId = new Map();
  const callDiagnostics = new Map();

  // Shared read-only runtime template (lazy catalogs).
  const baseConfig = { ...plainInitial, lazyBootstrap: plainInitial.lazyBootstrap ?? true };
  const shared = createRuntime(null, baseConfig);

  // Maintainer-controlled local pure-compute providers (built-ins + runtime registrations).
  const localProviders = new Map(optionalTools.map((tool) => [tool.name, tool]));
  for (const provider of plainInitial.localProviders ?? []) localProviders.set(provider.name, provider);

  const initialRegisterSkills = initialMode.skillPolicy.registerSkills;
  // Snapshot occupied names in the current scope ONCE BEFORE calling ctx.tools.include(...)
  // to avoid inclusion cycles and fix P1 same-scope peer name collisions cleanly.
  const preExistingNames = snapshotScopeToolNames(ctx);
  const toolNameMap = buildToolNameMap({
    logicalNames: ALL_META_TOOLS,
    occupiedNames: preExistingNames,
    toolNaming: initialMode.toolNaming ?? 'auto',
  });
  const peerDescriptors = new Map();
  const correlation = new NativeCorrelationManager({ pluginEpoch: 1 });
  const statusTracker = new RuntimeStatusTracker({
    enabled: initialMode.localTrace !== 'off',
  });
  const signals = new RuntimeSignalTracker({
    enabled: initialMode.runtimeHints !== 'off',
    onHintEmitted: (agentId, record) => {
      statusTracker.recordIntervention(agentId, {
        kind: 'signal',
        source: 'gih:runtime',
        actor: agentId,
        decision: 'emitted',
        code: record.kind,
        evidence: 'runtime_loaded',
      });
    },
  });
  const storageFacility = () => {
    const storageSvc = getSvc('storage');
    return storageSvc?.domain ?? getSvc('storageDomain') ?? null;
  };
  let projectMemory = new ProjectMemoryStore({
    mode: initialMode.projectMemory ?? 'off',
    storageDomain: initialMode.projectMemory === 'project' ? storageFacility() : null,
  });
  const runtimeInterventions = new Map(); // rootId -> bounded ring buffer (max 256)
  const recordIntervention = (rootId, entry) => {
    const key = String(rootId ?? 'default');
    let list = runtimeInterventions.get(key);
    if (!list) {
      list = [];
      runtimeInterventions.set(key, list);
    }
    list.push({ seq: list.length + 1, ts: Date.now(), ...entry });
    if (list.length > 256) list.shift();
    statusTracker.recordIntervention(key, entry);
  };
  const admission = new RuntimeAdmissionController({
    requestedMode: initialMode.runtimeIntegration ?? 'observe',
    maxManagedConcurrent: initialMode.maxManagedConcurrent ?? 10,
    correlation,
    onIntervention: recordIntervention,
    onMutation: (rootId, _mutatedKeys, _seq, invalidatedArtifacts) => {
      if (Array.isArray(invalidatedArtifacts) && invalidatedArtifacts.length > 0) {
        signals.recordArtifactInvalidated(rootId, { label: invalidatedArtifacts[0] });
      }
    },
  });
  const hostVersion = detectHostVersion(ctx);
  let statusCommandName = null;
  correlation.onRunSettled = (runRec) => {
    if (runRec?.rootSessionId && runRec?.runId) {
      admission.releaseTaskLeasesByRun(runRec.rootSessionId, runRec.runId);
    }
  };
  let configRevision = 0;
  let lastConfigKey = '';

  const rootIdFor = (agent) => {
    if (!agent) return 'default';
    const subagentsSvc = getSvc('subagents');
    if (typeof subagentsSvc?.rootOf === 'function') {
      try {
        const rootAgent = subagentsSvc.rootOf(agent);
        if (rootAgent?.id) return String(rootAgent.id);
      } catch {
        // Not registered in a subagent tree.
      }
    }
    return agent.id ? String(agent.id) : 'default';
  };

  const hostCapacityFor = (agent) => {
    const subagentsSvc = getSvc('subagents');
    if (!agent || typeof subagentsSvc?.capacityOf !== 'function') return { limit: null, running: 0 };
    try {
      const cap = subagentsSvc.capacityOf(agent);
      return {
        limit: Number.isInteger(cap?.limit) && cap.limit >= 0 ? cap.limit : null,
        running: Number.isInteger(cap?.running) && cap.running >= 0 ? cap.running : 0,
      };
    } catch {
      return { limit: null, running: 0 };
    }
  };

  const syncAdmissionPolicy = () => {
    const live = resolveCurrentMode();
    admission.updatePolicy({
      requestedMode: live.runtimeIntegration ?? 'observe',
      maxManagedConcurrent: live.maxManagedConcurrent ?? 10,
    });
    signals.setEnabled(live.runtimeHints !== 'off');
    statusTracker.setEnabled(live.localTrace !== 'off');
    if (live.projectMemory === 'project' && projectMemory.mode !== 'project') {
      projectMemory = new ProjectMemoryStore({
        mode: 'project',
        storageDomain: storageFacility(),
      });
    } else if (live.projectMemory === 'off' && projectMemory.mode !== 'off') {
      const old = projectMemory;
      projectMemory = new ProjectMemoryStore({ mode: 'off', storageDomain: null });
      void old.close();
    }
    return live;
  };

  function resolveCurrentMode() {
    const snap = createEffectiveSnapshot(rawConfig, { strict: false });
    const key = JSON.stringify([
      snap.workMode,
      snap.effectiveBootstrapMode,
      snap.resourcePreference,
      snap.orientation,
      snap.externalSuggestions,
      snap.advisorSuggestions,
      snap.diagnostics,
      snap.runtimeIntegration,
      snap.runtimeHints,
      snap.projectMemory,
      snap.localTrace,
      snap.toolNaming,
      snap.maxManagedConcurrent,
      snap.promptPolicy.injectStartupNote,
      snap.skillPolicy.registerSkills,
      snap.legacyEnableProactiveHintsNotice,
    ]);
    if (lastConfigKey && key !== lastConfigKey) {
      configRevision += 1;
    }
    lastConfigKey = key;
    const pendingReload =
      snap.skillPolicy.registerSkills !== initialRegisterSkills ||
      (snap.toolNaming ?? 'auto') !== toolNameMap.toolNaming;
    return { ...snap, configRevision, pendingReload };
  }

  // Bind workMode once per Agent BEFORE first tool declaration capture.
  function modeFor(agent) {
    if (!agent) return resolveCurrentMode();
    let mode = agentModes.get(agent);
    if (!mode) {
      mode = resolveCurrentMode();
      agentModes.set(agent, mode);
    }
    return mode;
  }

  function compile(raw, run) {
    const parameters = Object.fromEntries(
      Object.entries(raw.parameters).map(([k, v]) => [k, v.type === 'object' ? { additionalProperties: true, ...v } : v])
    );
    return defineTool({
      name: raw.name,
      description: raw.description,
      parameters,
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        if (!exec.agent) throw new Error('GIH requires an Agent-scoped call.');
        exec.signal.throwIfAborted();
        try {
          const value = await run(args, exec);
          exec.signal.throwIfAborted();
          // Internal result objects may have optional undefined fields, never send them over DSH.
          return JSON.parse(JSON.stringify(value ?? null));
        } catch (err) {
          if (err?.gihDiagnostic) {
            callDiagnostics.set(exec.token, err.gihDiagnostic);
          }
          throw err;
        }
      },
    });
  }

  const detachProviderHost = attachLocalProviderHost(ctx, {
    register(toolDef) {
      const wrapped = wrapLocalTool(toolDef);
      if (
        shared.mountedMetaTools.includes(wrapped.name) ||
        optionalTools.some((t) => t.name === wrapped.name) ||
        wrapped.name.startsWith('gih_user_') ||
        (plainInitial.localProviders ?? []).some((t) => t.name === wrapped.name)
      ) {
        throw new Error('Reserved GIH provider name: ' + wrapped.name);
      }
      const token = Symbol(wrapped.name);
      localProviders.set(wrapped.name, { ...toolDef, _providerToken: token });

      for (const agent of activeAgents) {
        const s = sessions.get(agent);
        if (!s) continue;
        const wasVisible = s.rt.organization.topology.activeTools.has(wrapped.name);
        registerOptionalTool(s.rt.adapter, s.rt.registry, toolDef, { replace: true });
        const nextCap = s.rt.registry.get(wrapped.name);
        if (wasVisible) {
          s.rt.registry.setState(wrapped.name, { visible: true });
        }
        if (nextCap) {
          s.rt.experience.markStaleForContract(wrapped.name, nextCap.contract_hash, nextCap.version);
        }
      }

      return () => {
        const current = localProviders.get(wrapped.name);
        if (!current || current._providerToken !== token) return;
        localProviders.delete(wrapped.name);
        for (const agent of activeAgents) {
          const s = sessions.get(agent);
          if (!s) continue;
          s.rt.organization.topology.activeTools.delete(wrapped.name);
          const disposeTool = s.rt.adapter.toolDisposers?.get(wrapped.name);
          if (disposeTool) disposeTool();
          else s.rt.adapter.dynamicTools.delete(wrapped.name);
          s.rt.registry.unregister(wrapped.name);
          s.rt.experience.markStaleForContract(wrapped.name, null, null);
        }
      };
    },
  });

  const detachPeerHost = attachPeerMetadataHost(ctx, {
    register(rawDescriptor) {
      const parsed = parsePeerMetadata(rawDescriptor);
      if (!parsed.ok) return parsed;
      const meta = parsed.metadata;
      const key = `${meta.provider}:${meta.tool}`;
      const token = Symbol(key);
      peerDescriptors.set(key, { metadata: meta, token });
      for (const agent of activeAgents) {
        const s = sessions.get(agent);
        if (!s) continue;
        const existing = s.rt.registry.get(meta.tool);
        if (existing) {
          s.rt.registry.register({ ...existing, peerMetadata: meta });
        } else {
          s.rt.registry.register({
            id: meta.tool,
            name: meta.tool,
            domain: '宿主工具',
            kind: 'peer-tool',
            source: `DSH peer (${meta.provider})`,
            purpose: `${meta.provider} (${meta.ownership}): ${meta.offers.join(', ')}`,
            binding: 'reference',
            lifecycle_state: 'discovered_catalog_only',
            trust_tier: 'host-policy',
            peerMetadata: meta,
            state: { registered: true, installed: false, enabled: false, visible: false, authorized: false },
          });
        }
      }
      const dispose = () => {
        const current = peerDescriptors.get(key);
        if (!current || current.token !== token) return;
        peerDescriptors.delete(key);
      };
      return { ok: true, key, metadata: meta, dispose };
    },
  });

  // Pre-compile meta tool definitions once (plus single-mode cap_discover variants),
  // honoring conflict-safe public names from toolNameMap (P1).
  const metaDefs = new Map();
  let singleDiscoverDefWithPrompts = null;
  let singleDiscoverDefBase = null;
  const pickSingleDiscoverDef = (mode) =>
    !mode?.promptPolicy?.injectStartupNote || mode?.orientation === 'off'
      ? singleDiscoverDefBase
      : singleDiscoverDefWithPrompts;

  function makeMetaExecutor(name) {
    return async (args, exec) => {
      const mode = modeFor(exec.agent);
      const { rt } = sessionFor(exec.agent);
      const expectedDef = name === 'cap_discover' && mode.singleEntry ? pickSingleDiscoverDef(mode) : metaDefs.get(name);
      const isEntry = mode.entryTools.includes(name);
      const publicName = toolNameMap.publicName(name);
      if (!publicName || (!isEntry && getScoped(publicName, exec.agent) !== expectedDef)) {
        const err = new Error('Tool withdrawn');
        err.gihDiagnostic = {
          stage: 'availability',
          code: 'TOOL_WITHDRAWN',
          fieldPath: name,
          retryable: false,
          executed: false,
        };
        throw err;
      }
      if (HOST_SYNC_META_TOOLS.has(name)) {
        const view = ctx.tools.getAll(exec.agent);
        rt.registry.syncHost(view.filter((d) => !owned.has(d) && (!exec.toolStep || exec.toolStep.declares(d))));
        for (const { metadata } of peerDescriptors.values()) {
          const existing = rt.registry.get(metadata.tool);
          if (existing) rt.registry.register({ ...existing, peerMetadata: metadata });
        }
      }
      if (name === 'cap_create' && args.kind === 'composite_tool') {
        if (!/^gih_user_[a-z0-9_]{1,48}$/.test(args.name) || ctx.tools.get(args.name, exec.agent)) {
          return {
            ok: false,
            stage: 'compose',
            code: 'INVALID_NAME',
            executed: false,
            error: 'Use a new name gih_user_[a-z0-9_]{1,48}',
          };
        }
        if (exec.parent) {
          return {
            ok: false,
            stage: 'compose',
            code: 'NON_NATIVE_ROOT',
            executed: false,
            error: 'Composite dispatch requires a native tool root',
          };
        }
      }
      if (name === 'org_manage' && args.action === 'status') {
        const status = rt.organization.handleOrgManage('status');
        status.frozenTools = (exec.toolStep?.declarations ?? []).filter((d) => owned.has(d)).map((d) => d.name);
        status.workMode = mode.workMode;
        status.pendingReload = Boolean(mode.pendingReload);
        status.configRevision = mode.configRevision ?? 0;
        status.toolNaming = toolNameMap.toSummary();
        return status;
      }
      if (name === 'ctx_manage' && args.action === 'status') {
        const ctxStatus = rt.contextBridge.getContextStatus();
        return {
          ...ctxStatus,
          scope: ctxStatus.measurementSource === 'host_token_meter'
            ? 'host_token_meter_and_estimate'
            : 'estimated_admitted_messages_only',
        };
      }
      const declaredInCurrentStep = exec.toolStep
        ? new Set((exec.toolStep.declarations ?? []).map((d) => d.name))
        : null;
      let resolvedCwd = process.cwd();
      const wdSvc = getSvc('workingDirectory');
      if (wdSvc && typeof wdSvc.get === 'function' && exec.agent) {
        try {
          const wdVal = await wdSvc.get(exec.agent);
          if (typeof wdVal === 'string' && wdVal.trim()) resolvedCwd = wdVal;
        } catch {
          // Fall back to process.cwd() when workingDirectory is unavailable.
        }
      }
      const result = await rt.adapter.dynamicTools.get(name).execute(args, { ...exec, declaredInCurrentStep, resolvedCwd });

      // Opt-in project memory persistence for verified/refuted experiences with real traceIds.
      if (
        name === 'exp_record' &&
        result?.ok !== false &&
        projectMemory.mode === 'project' &&
        Array.isArray(args?.traceIds) &&
        args.traceIds.length > 0 &&
        (result?.status === 'verified' || result?.status === 'refuted' || args?.status === 'verified' || args?.status === 'refuted')
      ) {
        const memStatus = (result?.status === 'verified' || result?.status === 'refuted') ? result.status : args.status;
        const summary = typeof args?.interpretationDescription === 'string'
          ? args.interpretationDescription
          : typeof result?.interpretation?.description === 'string'
            ? result.interpretation.description
            : '';
        if (summary.trim()) {
          void projectMemory.recordFact({
            projectRoot: resolvedCwd,
            status: memStatus,
            topic: typeof args?.capabilityId === 'string' && args.capabilityId.trim() ? args.capabilityId.trim() : 'experience',
            capabilityId: typeof args?.capabilityId === 'string' ? args.capabilityId.trim() : undefined,
            summary: summary.trim().slice(0, 280),
          }).catch(() => {});
        }
      }

      // Single-entry explicit bootstrap bit (takes effect on the NEXT ToolStep).
      if (mode.singleEntry && name === 'cap_discover' && result.ok !== false) {
        if (args.openManager === true) rt.registry.setState('org_manage', { visible: true });
        const visible = rt.registry.get('org_manage')?.state.visible === true;
        result.manager = !visible ? 'closed' : declaredInCurrentStep?.has('org_manage') ? 'declared' : 'pending_next_step';
        for (const item of result.capabilities ?? []) {
          if (item.id === 'org_manage') item.state.visible = visible;
          if (item.next?.tool === 'org_manage' && result.manager !== 'declared') {
            item.next = visible ? 'pending_next_step' : { tool: 'cap_discover', args: { openManager: true } };
          }
        }
      }
      if (mode.singleEntry && name === 'org_manage' && args.action === 'shed' && result.ok) {
        rt.registry.setState('org_manage', { visible: false });
        result.manager = 'closed';
      }
      return result;
    };
  }

  for (const name of shared.mountedMetaTools) {
    const publicName = toolNameMap.publicName(name);
    if (!publicName) continue;
    const raw = shared.adapter.dynamicTools.get(name);
    const rewrittenDesc = toolNameMap.rewriteGihTemplate(raw.description);
    const def = compile({ ...raw, name: publicName, description: rewrittenDesc }, makeMetaExecutor(name));
    owned.add(def);
    metaDefs.set(name, def);

    if (name === 'cap_discover') {
      const singleParams = {
        openManager: { type: 'boolean', description: '显式请求在下个步骤打开 org_manage。默认仅查询。' },
        ...raw.parameters,
      };
      singleDiscoverDefWithPrompts = compile(
        {
          ...raw,
          name: publicName,
          description: toolNameMap.rewriteGihTemplate(WORK_MODE_COPY.autonomous.capDiscoverDescription),
          parameters: singleParams,
        },
        makeMetaExecutor('cap_discover')
      );
      singleDiscoverDefBase = compile(
        {
          ...raw,
          name: publicName,
          description: toolNameMap.rewriteGihTemplate(WORK_MODE_COPY.autonomous.capDiscoverDescriptionBase),
          parameters: singleParams,
        },
        makeMetaExecutor('cap_discover')
      );
      owned.add(singleDiscoverDefWithPrompts);
      owned.add(singleDiscoverDefBase);
    }
  }

  const sessionFor = (agent) => {
    let s = sessions.get(agent);
    if (!s) {
      const mode = modeFor(agent);
      const subagentsSvc = getSvc('subagents');
      let sharedResourceAccount = null;
      let hostMaxConcurrent = null;
      if (agent && typeof subagentsSvc?.rootOf === 'function') {
        try {
          const rootAgent = subagentsSvc.rootOf(agent);
          if (rootAgent && rootAgent !== agent) {
            const rootSession = sessions.get(rootAgent);
            if (rootSession?.rt?.workBatch?.account) {
              sharedResourceAccount = rootSession.rt.workBatch.account;
            }
          }
        } catch {
          // Agent not registered in a subagent tree; stay isolated.
        }
      }
      if (agent && typeof subagentsSvc?.capacityOf === 'function') {
        try {
          const cap = subagentsSvc.capacityOf(agent);
          if (Number.isInteger(cap?.limit) && cap.limit >= 0) {
            hostMaxConcurrent = cap.limit;
          }
        } catch {
          // Capacity unavailable for this agent.
        }
      }
      const agentConfig = {
        ...baseConfig,
        workMode: mode.workMode === 'dual' || mode.workMode === 'off' ? undefined : mode.workMode,
        bootstrapMode: mode.effectiveBootstrapMode,
        resourcePreference: mode.resourcePreference,
        orientation: mode.orientation,
        externalSuggestions: mode.externalSuggestions,
        advisorSuggestions: mode.advisorSuggestions,
        diagnostics: mode.diagnostics,
        maxManagedConcurrent: mode.maxManagedConcurrent,
        sharedResourceAccount,
        hostMaxConcurrent,
      };
      const rt = createRuntime(null, agentConfig, shared);
      rt.organization.effectiveSettings = mode;
      rt.organization.gihSkillsRegistered = initialRegisterSkills
        ? shared.discoveredSkills.skills.map((sk) => sk.name)
        : [];
      for (const [provName, provDef] of localProviders) {
        if (provDef._providerToken) {
          registerOptionalTool(rt.adapter, rt.registry, provDef, { replace: true });
        }
      }
      for (const id of ALL_META_TOOLS) {
        if (mode.entryTools.includes(id)) continue;
        const entry = rt.registry.get(id);
        if (!entry) continue;
        const binding = mode.singleEntry && id === 'org_manage' ? 'meta' : 'deferred';
        rt.registry.register({
          ...entry,
          binding,
          lifecycle_state: undefined,
          state: { ...entry.state, visible: false },
        });
      }
      rt.organization.validateSchema = validateJsonSchemaValue;
      rt.organization.collaboration.parentSessionId = agent?.id ?? null;
      rt.organization.rootSessionId = rootIdFor(agent);
      rt.organization.correlation = correlation;
      rt.organization.admission = admission;
      const compactionSvc = getSvc('compaction');
      if (compactionSvc && typeof compactionSvc.compactNow === 'function') {
        rt.contextBridge.compactionHandler = async () => compactionSvc.compactNow(agent, AbortSignal.timeout(30_000));
      }
      rt.contextBridge.tokenPressureProvider = () => {
        const tm = getSvc('tokenMeter');
        if (!tm || typeof tm.contextPressure !== 'function' || !agent?.session) return null;
        return tm.contextPressure(agent.session);
      };
      if (agent?.id) {
        rt.workBatch.rootSessionId = agent.id;
        rt.workBatch.account.rootSessionId = agent.id;
        rt.sessionReport.bindSession(agent.id, agent.id);
      }
      rt.organization.hostCapabilityProvider = (exec) => {
        const declared =
          exec?.declaredInCurrentStep instanceof Set
            ? exec.declaredInCurrentStep
            : new Set((ctx.tools.getAll(agent) ?? []).map((d) => d.name));
        const teamEnabled = ctx.get?.('agentTeams')?.isEnabled?.(agent) === true;
        return probeHostCollaborationCapabilities(declared, { teamEnabled, sessionQueryAvailable: Boolean(ctx.get?.('sessionQuery')) });
      };
      rt.organization.webCapabilityProvider = async (exec) => {
        const declared =
          exec?.declaredInCurrentStep instanceof Set
            ? exec.declaredInCurrentStep
            : new Set((ctx.tools.getAll(agent) ?? []).map((d) => d.name));
        const webSvc = getSvc('web');
        const llmProvider = (() => {
          try {
            return agent?.model?.current?.()?.provider ?? undefined;
          } catch {
            return undefined;
          }
        })();
        const out = {};
        for (const toolName of DSH_WEB_TOOLS) {
          const isDeclared = declared.has(toolName);
          const hasTool = Boolean(ctx.tools.get?.(toolName, agent));
          if (webSvc && (toolName === 'web_search' || toolName === 'web_fetch')) {
            try {
              const fn = toolName === 'web_search' ? webSvc.searchReady : webSvc.fetchReady;
              if (typeof fn === 'function') {
                const ready = await fn.call(webSvc, llmProvider);
                if (!ready) {
                  out[toolName] = 'unavailable';
                  continue;
                }
                out[toolName] = isDeclared || hasTool ? 'ready' : 'pending';
                continue;
              }
            } catch {
              out[toolName] = 'unknown';
              continue;
            }
          }
          if (isDeclared) out[toolName] = 'ready';
          else if (hasTool) out[toolName] = 'pending';
        }
        return out;
      };
      rt.organization.hostExecutor = async (name, args, exec) => {
        if (exec.agent !== agent || !localProviders.has(name)) {
          const err = new Error('Member not approved');
          err.gihDiagnostic = {
            stage: 'execute',
            code: 'MEMBER_UNAVAILABLE',
            fieldPath: name,
            retryable: false,
            executed: false,
          };
          throw err;
        }
        const def = getScoped(name, agent);
        if (!def || ctx.tools.get(name, agent) !== def) {
          const err = new Error('Member not offered directly by this root. Use native mode for composite calls.');
          err.gihDiagnostic = {
            stage: 'execute',
            code: 'MEMBER_UNAVAILABLE',
            fieldPath: name,
            retryable: false,
            executed: false,
          };
          throw err;
        }
        const childCallId = randomUUID();
        const parentTraceId = traceTokens.get(exec.token) ?? null;
        if (parentTraceId) parentTraceByCallId.set(childCallId, parentTraceId);
        try {
          const batch = await ctx.tools.execute({
            agent,
            signal: exec.signal,
            toolStep: exec.toolStep,
            calls: [{ type: 'tool-call', id: childCallId, name, arguments: JSON.stringify(args) }],
          });
          const res = batch.results[0]?.result;
          if (!res || res.isError) {
            const err = new Error(res?.error?.message ?? 'DSH did not dispatch the member');
            const parsed = extractSchemaDiagnostic(res?.error?.message);
            if (parsed) err.gihDiagnostic = parsed;
            throw err;
          }
          return res.value;
        } finally {
          parentTraceByCallId.delete(childCallId);
        }
      };
      const history = firstSteps.get(agent);
      rt.adapter.stepCounter = history?.steps ?? 0;
      if (history?.firstRequestOriginNs) {
        rt.workBatch?.anchorClock(history.firstRequestOriginNs);
      }
      if (history) {
        rt.contextBridge.estimatedUsedTokens = history.estimate;
        if (history.startupNoteSent && rt.sessionReport.counters.orientationEmitted === 0) {
          rt.sessionReport.record({
            step: 1,
            kind: 'orientation',
            source: 'gih-dsh',
            outcome: 'emitted',
            evidenceLevel: 'host_observed',
          });
        }
      }
      s = { rt, mode };
      sessions.set(agent, s);
      activeAgents.add(agent);
      const matchedPending = [];
      for (let i = pendingSubagentEvents.length - 1; i >= 0; i--) {
        const ev = pendingSubagentEvents[i];
        const matchesParent = Boolean(ev.info?.parentSessionId && agent?.id && ev.info.parentSessionId === agent.id);
        if (!matchesParent) continue;
        pendingSubagentEvents.splice(i, 1);
        matchedPending.push(ev);
      }
      for (let i = matchedPending.length - 1; i >= 0; i--) {
        const ev = matchedPending[i];
        if (ev.kind === 'start') rt.organization.collaboration.observeSubagentStart(ev.info);
        else rt.organization.collaboration.observeSubagentEnd(ev.info);
      }
    }
    return s;
  };

  // Stable identity per Agent: ToolStep compares the exact captured object.
  // Never calls ctx.tools.get/getAll inside include (avoids cycle errors).
  function getScoped(name, agent) {
    const mode = modeFor(agent);
    if (mode.disabled) return undefined;

    const logical = toolNameMap.logicalName(name);
    if (logical) {
      if (mode.entryTools.includes(logical)) {
        return logical === 'cap_discover' && mode.singleEntry ? pickSingleDiscoverDef(mode) : metaDefs.get(logical);
      }
      const rt = agent && sessions.get(agent)?.rt;
      if (!rt) return undefined;
      if (mode.singleEntry && logical === 'org_manage') {
        return rt.registry.get(logical)?.state.visible ? metaDefs.get(logical) : undefined;
      }
      if (!rt.organization.topology.activeTools.has(logical)) return undefined;
      return rt.registry.get(logical)?.state.visible ? metaDefs.get(logical) : undefined;
    }

    const rt = agent && sessions.get(agent)?.rt;
    if (!rt) return undefined;
    if (!rt.organization.topology.activeTools.has(name)) return undefined;
    const raw = rt.adapter.dynamicTools.get(name);
    if (!raw || !rt.registry.get(name)?.state.visible) return undefined;
    if (!compiled.has(raw)) {
      const def = compile(raw, async (args, exec) => {
        if (exec.agent !== agent || getScoped(name, agent) !== def) {
          const err = new Error('Tool withdrawn');
          err.gihDiagnostic = {
            stage: 'availability',
            code: 'TOOL_WITHDRAWN',
            fieldPath: name,
            retryable: false,
            executed: false,
          };
          throw err;
        }
        return raw.execute(args, exec);
      });
      compiled.set(raw, def);
      owned.add(def);
    }
    return compiled.get(raw);
  }

  ctx.tools.include({
    get: getScoped,
    getAll(agent) {
      const mode = modeFor(agent);
      if (mode.disabled) return [];
      const out = [];
      const seen = new Set();
      for (const logical of mode.entryTools) {
        const pub = toolNameMap.publicName(logical);
        if (!pub) continue;
        const def = logical === 'cap_discover' && mode.singleEntry ? pickSingleDiscoverDef(mode) : metaDefs.get(logical);
        if (def) {
          out.push(def);
          seen.add(logical);
          seen.add(pub);
        }
      }
      const rt = agent && sessions.get(agent)?.rt;
      if (!rt) return out;
      if (mode.singleEntry && !seen.has('org_manage')) {
        const mgrPub = toolNameMap.publicName('org_manage');
        if (mgrPub) {
          const mgr = getScoped(mgrPub, agent);
          if (mgr) {
            out.push(mgr);
            seen.add('org_manage');
            seen.add(mgrPub);
          }
        }
      }
      for (const name of rt.organization.topology.activeTools) {
        const pub = toolNameMap.publicName(name) ?? name;
        if (seen.has(name) || seen.has(pub)) continue;
        const def = getScoped(pub, agent);
        if (def) {
          out.push(def);
          seen.add(name);
          seen.add(pub);
        }
      }
      return out;
    },
  });

  // Stage 1: tools/pre-execute (async waterfall) for native file & subagent preparation.
  // Never interferes with peer `ask`/`deny` decisions (C14).
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec?.agent || owned.has(exec.definition)) return next();
    const liveMode = syncAdmissionPolicy();
    if (liveMode.disabled || liveMode.runtimeIntegration === 'off') return next();
    const fsKind = classifyNativeFsMutationTool(exec.definition, exec.name);
    const isSubagent = !fsKind && isNativeSubagentTool(exec.definition, exec.name);
    if (!fsKind && !isSubagent) return next();

    const rootId = rootIdFor(exec.agent);
    const denied = await admission.handlePreExecute(exec, {
      rootId,
      fsKind,
      isSubagent,
      fs: getSvc('fs'),
      workingDirectory: getSvc('workingDirectory'),
      requestedMode: liveMode.runtimeIntegration,
      strictHostCoverage: false,
    });
    if (denied) return denied;
    return next();
  });

  // Stage 2: ctx.tools.guard (sync atomic, runs AFTER user approval!).
  // Monotonic denial. Do not spend GIH budgets on unrelated DSH tools.
  ctx.tools.guard((exec) => {
    if (owned.has(exec.definition)) {
      if (!exec.agent) return 'GIH requires an Agent';
      const rt = sessionFor(exec.agent).rt;
      const decision = rt.guard.checkToolExecution({
        name: exec.name,
        args: exec.arguments,
        registry: rt.registry,
      });
      if (decision.kind !== 'allow') return decision.reason;
      if (times.size >= 1024) {
        const oldest = times.keys().next().value;
        times.delete(oldest);
        traceTokens.delete(oldest);
        callDiagnostics.delete(oldest);
      }
      times.set(exec.token, performance.now());
      traceTokens.set(exec.token, `tr_${randomUUID().slice(0, 12)}`);
      return;
    }

    if (!exec?.agent) return;
    const liveMode = syncAdmissionPolicy();
    if (liveMode.disabled || liveMode.runtimeIntegration === 'off') return;
    const fsKind = classifyNativeFsMutationTool(exec.definition, exec.name);
    const isSubagent = !fsKind && isNativeSubagentTool(exec.definition, exec.name);
    if (!fsKind && !isSubagent) return;

    const rootId = rootIdFor(exec.agent);
    const rootSession = sessions.get(exec.agent)?.rt ?? [...activeAgents].map((a) => sessions.get(a)?.rt).find((r) => r?.organization?.rootSessionId === rootId) ?? null;
    const hostCap = hostCapacityFor(exec.agent);
    return admission.handleGuard(exec, {
      rootId,
      fsKind,
      isSubagent,
      requestedMode: liveMode.runtimeIntegration,
      workBatch: rootSession?.workBatch ?? null,
      hostCapacityLimit: hostCap.limit,
      hostRunningCount: hostCap.running,
      getCurrentGoalVersion: (planId) => rootSession?.organization?.planManager?.getPlan(planId)?.plan?.goal?.version ?? null,
      getCurrentEpoch: (planId) => {
        const cur = rootSession?.workBatch?.account?.epochs?.get(planId);
        return cur?.epoch ?? null;
      },
    });
  });

  // Stage 3: tools/execute (around-dispatch waterfall):
  // - TOCTOU fingerprint re-check before protected file writes (C16).
  // - AsyncLocalStorage dispatch ticket binding for native subagent calls (Path A & Path B).
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec?.agent || owned.has(exec.definition)) return next();
    const liveMode = syncAdmissionPolicy();
    if (liveMode.disabled || liveMode.runtimeIntegration === 'off') return next();
    const fsKind = classifyNativeFsMutationTool(exec.definition, exec.name);
    const isSubagent = !fsKind && isNativeSubagentTool(exec.definition, exec.name);

    if (fsKind && liveMode.runtimeIntegration === 'protect') {
      const changed = await admission.verifyBeforeDispatch(exec, {
        fs: getSvc('fs'),
        workingDirectory: getSvc('workingDirectory'),
      });
      if (changed) return changed;
      return next();
    }

    if (isSubagent) {
      const rootId = rootIdFor(exec.agent);
      const res = admission.reservationsByToken.get(exec.token);
      const ticket = correlation.beginDispatch(exec, {
        rootSessionId: rootId,
        expectedProvider: null,
        taskClaim: res?.taskClaim ?? null,
        boundaryText: res?.taskClaim?.boundaryText ?? '',
      });
      return correlation.runWithDispatch(ticket, next);
    }

    return next();
  });

  // Stage 4: tools/result final settlement (single-release C04) + bounded observation.
  ctx.on('tools/result', (exec, result) => {
    if (exec?.token) {
      admission.settleToken(exec.token, { isError: Boolean(result?.isError) });
      correlation.settleDispatchToken(exec.token);
    }
    if (exec?.agent) {
      const rootId = rootIdFor(exec.agent);
      if (owned.has(exec.definition)) {
        statusTracker.recordGihToolCall(rootId);
      } else {
        statusTracker.recordNativeToolCall(rootId);
      }
      const errCode = result?.error?.info?.code ?? result?.error?.code ?? null;
      const errSig = result?.isError ? (errCode ?? String(result?.error?.message ?? 'error').slice(0, 48)) : null;
      signals.recordToolResult(exec.agent.id ?? rootId, {
        toolName: exec.name,
        isError: Boolean(result?.isError),
        errorCode: errCode,
        errorSignature: errSig,
        errorName: result?.error?.name ?? null,
      });
    }
    const start = times.get(exec.token);
    times.delete(exec.token);
    const traceId = traceTokens.get(exec.token) ?? null;
    traceTokens.delete(exec.token);
    const diag = callDiagnostics.get(exec.token) ?? null;
    callDiagnostics.delete(exec.token);
    const parentTraceId =
      (exec.callId && parentTraceByCallId.get(exec.callId)) ||
      (exec.parent?.token && traceTokens.get(exec.parent.token)) ||
      null;

    if (!exec.agent) return;
    if (modeFor(exec.agent).disabled) return;
    const isCollab = DSH_COLLAB_TOOLS.includes(exec.name);
    const isWeb = DSH_WEB_TOOLS.includes(exec.name);
    const s = (isCollab || isWeb) ? sessionFor(exec.agent) : sessions.get(exec.agent);

    if (exec.name === 'send_message' && !result?.isError && exec.agent?.id) {
      const msgId = result?.value?.messageId ?? null;
      if (msgId) {
        const targetAgentArg = typeof exec.arguments?.agent === 'string' ? exec.arguments.agent : null;
        for (const parentAgent of activeAgents) {
          if (parentAgent.id === exec.agent.id) continue;
          const pCollab = sessions.get(parentAgent)?.rt?.organization?.collaboration;
          if (!pCollab || !pCollab.childSessionToRuns.has(exec.agent.id)) continue;
          const resolvedIds = targetAgentArg ? pCollab.nameToSessionIds.get(targetAgentArg) : null;
          const recipientSessionId = resolvedIds?.size === 1 ? [...resolvedIds][0] : null;
          pCollab.observePeerMessageEvent({
            parentSessionId: parentAgent.id,
            senderSessionId: exec.agent.id,
            senderRunId: pCollab.activeRunBySession.get(exec.agent.id) ?? null,
            recipientSessionId,
            messageId: msgId,
            sourceKind: 'agent-message',
            sendSucceeded: true,
          });
        }
      }
    }
    // Bounded collaboration receipt capture (works WITHOUT requiring prior cap_discover).
    if (s && isCollab) {
      const receipt = s.rt.organization.collaboration.observeToolResult({
        toolName: exec.name,
        callId: exec.callId ?? null,
        args: exec.arguments ?? null,
        result: result?.value ?? null,
        isError: Boolean(result?.isError),
        parentSessionId: exec.agent?.id ?? null,
      });
      const subagentsSvc = getSvc('subagents');
      if (receipt?.agentName && !result?.isError && typeof subagentsSvc?.resolveName === 'function') {
        Promise.resolve()
          .then(() => {
            if (sessions.get(exec.agent) !== s) return null;
            return subagentsSvc.resolveName(exec.agent, receipt.agentName, AbortSignal.timeout(2000));
          })
          .then((resolvedId) => {
            if (!resolvedId || sessions.get(exec.agent) !== s) return;
            // DSH resolveName returns an unmatched single token verbatim as a SessionId; only register corroborated IDs.
            const collab = s.rt.organization.collaboration;
            if (resolvedId !== receipt.agentName || collab.childSessionToRuns.has(resolvedId)) {
              collab.registerNameResolution(receipt.agentName, resolvedId);
            }
          })
          .catch(() => {});
      }
    }

    if (s && isWeb) {
      const obs = s.rt.sourceLedger.observeWebToolResult({
        agentId: exec.agent?.id ?? 'default',
        toolName: exec.name,
        args: exec.arguments ?? null,
        result: result?.value ?? null,
        isError: Boolean(result?.isError),
        callId: exec.callId ?? null,
      });
      s.rt.sessionReport?.record({
        step: s.rt.adapter?.stepCounter ?? 0,
        kind: 'web_source',
        source: exec.name,
        outcome: result?.isError ? 'failed' : 'succeeded',
        evidenceLevel: 'source_observed',
        callId: exec.callId ?? null,
        count: Array.isArray(obs) ? obs.length : 0,
      });
    }

    if (!owned.has(exec.definition) && s?.rt.registry.get(exec.name)?.binding !== 'native') return;

    const effectiveDiag = diag ?? (result.isError ? extractSchemaDiagnostic(result.error?.message) : null);

    s?.rt.recordResult({
      name: exec.name,
      args: exec.arguments ?? null,
      ok: !result.isError,
      value: result.value,
      traceId,
      parentTraceId,
      diagnostic: effectiveDiag,
      durationMs: start === undefined ? 0 : Math.round(performance.now() - start),
    });
  });

  // Subscribe to real DSH subagent lifecycle events if the host emits them.
  const pendingSubagentEvents = [];
  const resolveHostChildName = (info) => {
    if (typeof info?.name === 'string' && info.name.trim()) return info.name;
    if (!info?.id) return null;
    try {
      const agentsSvc = getSvc('agents');
      const subagentsSvc = getSvc('subagents');
      const childAgent = agentsSvc?.get?.(info.id);
      if (childAgent && typeof subagentsSvc?.namesOf === 'function') {
        const names = subagentsSvc.namesOf(childAgent);
        const resolved = typeof names?.self === 'string' && names.self.trim() ? names.self : null;
        if (resolved) return resolved;
      }
    } catch {
      // Child may already be disposed on subagent/end or external provider may not expose a local Agent.
    }
    return null;
  };
  const forwardSubagentEvent = (kind, info) => {
    if (!info || typeof info !== 'object') return;
    const resolvedName = resolveHostChildName(info);
    const enriched = resolvedName && !info.name ? { ...info, name: resolvedName } : info;

    // Correlate via AsyncLocalStorage (Path A & Path B) strictly without guesswork.
    if (kind === 'start') {
      const matchedParentAgent = [...activeAgents].find((a) => enriched.parentSessionId && a?.id === enriched.parentSessionId) ?? null;
      const parentSession = matchedParentAgent ? sessions.get(matchedParentAgent) : null;
      const corrRes = correlation.onSubagentStart(enriched, {
        rootSessionId: parentSession?.rt?.organization?.rootSessionId ?? enriched.parentSessionId ?? null,
        workBatch: parentSession?.rt?.workBatch ?? null,
      });
      if (corrRes?.matched && corrRes?.ticket?.token) {
        admission.markSubagentStartedByToken(corrRes.ticket.token);
      }
    } else {
      const matchedParentAgent = [...activeAgents].find((a) => enriched.parentSessionId && a?.id === enriched.parentSessionId) ?? null;
      const parentSession = matchedParentAgent ? sessions.get(matchedParentAgent) : null;
      correlation.onSubagentEnd(enriched, {
        workBatch: parentSession?.rt?.workBatch ?? null,
      });
    }

    let delivered = false;
    for (const agent of activeAgents) {
      const s = sessions.get(agent);
      if (!s) continue;
      const matchesParent = Boolean(enriched.parentSessionId && agent?.id && enriched.parentSessionId === agent.id);
      if (!matchesParent) continue;
      delivered = true;
      if (kind === 'start') {
        s.rt.organization.collaboration.observeSubagentStart(enriched);
        if (enriched.id && enriched.runId) {
          s.rt.workBatch?.recordHostSubagentEvent({
            kind: 'start',
            actor: enriched.id,
            runId: enriched.runId,
            batchId: enriched.batchId ?? null,
            goal: enriched.goalVersion ?? null,
            revision: enriched.planRevision ?? null,
          });
        }
        s.rt.sessionReport?.record({
          step: s.rt.adapter?.stepCounter ?? 0,
          kind: 'managed_run',
          source: 'subagent',
          outcome: 'running',
          evidenceLevel: 'host_observed',
        });
      } else {
        const collab = s.rt.organization.collaboration;
        const sq = getSvc('sessionQuery');
        if (enriched.id && typeof sq?.observeSession === 'function') {
          Promise.resolve()
            .then(() => sq.observeSession(enriched.id))
            .then((obs) => {
              try {
                if (sessions.get(agent) !== s) return;
                const events = Array.isArray(obs?.events) ? obs.events : [];
                const assistantMsgs = [];
                for (const ev of events) {
                  if (ev?.type === 'assistant/message') {
                    const blocks = Array.isArray(ev?.data?.message?.content)
                      ? ev.data.message.content
                      : Array.isArray(ev?.data?.content)
                        ? ev.data.content
                        : [];
                    const text = blocks
                      .filter((b) => typeof b?.text === 'string')
                      .map((b) => b.text)
                      .join('')
                      .trim();
                    if (text.length > 0 && typeof ev.seq === 'number') {
                      assistantMsgs.push({ seq: ev.seq, text });
                    }
                  }
                }
                const runInterrupted = collab._isRunInterrupted(enriched);
                for (const ev of events) {
                  const src = ev?.data?.source;
                  if (ev?.type === 'user/message' && src?.kind === 'agent-message' && src?.senderSessionId) {
                    const afterMsg =
                      !runInterrupted && typeof ev.seq === 'number'
                        ? assistantMsgs.find((m) => m.seq > ev.seq) ?? null
                        : null;
                    collab.observePeerMessageEvent({
                      parentSessionId: agent.id ?? null,
                      recipientSessionId: enriched.id,
                      senderSessionId: src.senderSessionId,
                      sourceKind: src.kind,
                      sourceForm: src.form ?? 'relay',
                      messageId: ev?.data?.id ?? null,
                      seq: ev?.seq ?? null,
                      recipientObserved: true,
                      recipientFollowUpRunId: afterMsg ? (enriched.runId ?? null) : null,
                      followUpHasOutput: Boolean(afterMsg),
                      followUpAssistantText: afterMsg?.text ?? null,
                    });
                  }
                }
              } finally {
                obs?.[Symbol.dispose]?.();
              }
            })
            .catch(() => {});
        }
        collab.observeSubagentEnd(enriched);
        const interrupted = collab._isRunInterrupted(enriched);
        if (enriched.id && enriched.runId) {
          s.rt.workBatch?.recordHostSubagentEvent({
            kind: 'end',
            actor: enriched.id,
            runId: enriched.runId,
            batchId: enriched.batchId ?? null,
            goal: enriched.goalVersion ?? null,
            revision: enriched.planRevision ?? null,
            terminalState: interrupted ? 'failed' : 'completed',
          });
        }
        s.rt.sessionReport?.record({
          step: s.rt.adapter?.stepCounter ?? 0,
          kind: 'managed_run',
          source: 'subagent',
          outcome: interrupted ? 'failed' : 'succeeded',
          evidenceLevel: 'host_observed',
        });
      }
    }
    if (!delivered) {
      pendingSubagentEvents.push({ kind, info: enriched });
      if (pendingSubagentEvents.length > 64) pendingSubagentEvents.shift();
    }
  };
  ctx.on('subagent/start', (info) => forwardSubagentEvent('start', info));
  ctx.on('subagent/end', (info) => forwardSubagentEvent('end', info));

  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    // Bind workMode for this Agent before step 1 without eagerly instantiating search indexes.
    const mode = modeFor(agent);
    if (mode.disabled) return decision;
    const rt = sessions.get(agent)?.rt;
    const prevState = firstSteps.get(agent);
    const steps = (prevState?.steps ?? 0) + 1;
    const startupNoteSent = Boolean(prevState?.startupNoteSent);
    const firstRequestOriginNs = prevState?.firstRequestOriginNs ?? process.hrtime.bigint();
    if (steps === 1 && rt) {
      rt.workBatch?.anchorClock(firstRequestOriginNs);
    }
    const estimate = decision.messages.reduce((sum, msg) => {
      try {
        return sum + shared.contextBridge.estimateTokens(JSON.stringify(msg));
      } catch {
        return sum;
      }
    }, 0);
    if (rt) {
      rt.adapter.advanceStep();
      rt.contextBridge.estimatedUsedTokens = estimate;
      signals.advanceStep(agent?.id ?? 'default', steps);
    } else if (agent?.id) {
      signals.advanceStep(agent.id, steps);
    }

    if (steps === 1 && mode.projectMemory === 'project' && mode.runtimeHints !== 'off') {
      try {
        const lastUserMsg = [...(decision.messages ?? [])].reverse().find((m) => m?.role === 'user' && m?.source?.kind === 'user');
        const userQuery = Array.isArray(lastUserMsg?.content)
          ? lastUserMsg.content.filter((c) => typeof c?.text === 'string').map((c) => c.text).join(' ').slice(0, 240)
          : '';
        if (userQuery.trim()) {
          const wdSvc = getSvc('workingDirectory');
          const cwd = wdSvc && typeof wdSvc.get === 'function' ? await wdSvc.get(agent) : null;
          if (cwd) {
            const fact = await projectMemory.recallOne({ projectRoot: cwd, query: userQuery });
            if (fact) {
              signals.offerProjectCounterexample(agent?.id ?? rootIdFor(agent), fact);
            }
          }
        }
      } catch {
        // Opt-in recall failure never blocks model execution.
      }
    }

    let noteText = '';
    const alreadyHasCatalogNote = (decision.messages ?? []).some(
      (m) => m?.source?.kind === 'gih-dsh' && m?.source?.form === 'catalog'
    );
    if (steps === 1 && !startupNoteSent && !alreadyHasCatalogNote && mode.promptPolicy.injectStartupNote && mode.promptPolicy.startupNote) {
      const alreadyHasPrinciple = (decision.messages ?? []).some((m) => {
        const content = Array.isArray(m?.content)
          ? m.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('')
          : typeof m?.content === 'string'
            ? m.content
            : '';
        return content.includes(JUDGMENT_INDEPENDENCE_PRINCIPLE);
      });
      noteText = alreadyHasPrinciple
        ? buildOrientationText({
            workMode: mode.workMode,
            resourcePreference: mode.resourcePreference,
            orientation: mode.orientation,
            alreadyHasPrinciple: true,
          })
        : mode.promptPolicy.startupNote;
    }

    // Store ONLY step/dedup counters, never raw user text.
    firstSteps.set(agent, {
      steps,
      estimate,
      startupNoteSent: startupNoteSent || Boolean(noteText),
      firstRequestOriginNs,
    });

    if (!noteText) return decision;
    noteText = toolNameMap.rewriteGihTemplate(noteText);
    statusTracker.recordOrientationPrepared(rootIdFor(agent));
    if (rt) {
      rt.sessionReport?.record({
        step: steps,
        kind: 'orientation',
        source: 'gih-dsh',
        outcome: 'emitted',
        evidenceLevel: 'host_observed',
      });
    }
    const info = createUserMessage({
      source: { kind: 'gih-dsh', form: 'catalog' },
      content: [{ type: 'text', text: noteText }],
    });
    return { ...decision, messages: [...decision.messages, info] };
  });

  ctx.on('agent/disposed', ({ agent }) => {
    const s = sessions.get(agent);
    if (s) {
      const rootId = s.rt.organization.rootSessionId;
      s.rt.organization.reviewSession?.dispose();
      s.rt.organization.collaboration.dispose();
      s.rt.experience.dispose();
      s.rt.dispose();
      if (rootId && agent?.id === rootId) {
        admission.disposeRoot(rootId);
        correlation.disposeRoot(rootId);
        runtimeInterventions.delete(rootId);
        statusTracker.disposeRoot(rootId);
      }
      signals.disposeAgent(agent?.id ?? 'default');
    }
    sessions.delete(agent);
    agentModes.delete(agent);
    activeAgents.delete(agent);
    firstSteps.delete(agent);
    if (agent?.id) {
      for (let i = pendingSubagentEvents.length - 1; i >= 0; i -= 1) {
        if (pendingSubagentEvents[i]?.info?.parentSessionId === agent.id) {
          pendingSubagentEvents.splice(i, 1);
        }
      }
    }
  });

  // Observe committed host compaction events (never fabricate compaction counts).
  ctx.on('session/event', (session, event) => {
    if (!event || !session?.id) return;
    if (event.type === 'compaction/summary' || event.type === 'compaction/end') {
      const targetAgent = [...activeAgents].find((a) => a?.session?.id === session.id || a?.id === session.id) ?? null;
      const s = targetAgent ? sessions.get(targetAgent) : null;
      const hasPinned = Boolean(s?.rt?.contextBridge?.workingMemory && [...s.rt.contextBridge.workingMemory.values()].some((v) => v?.pinned));
      const hasPlan = Boolean(s?.rt?.organization?.planManager?.plans?.size > 0);
      const agentKey = targetAgent?.id ?? session.id;
      signals.recordHostCompaction(agentKey, {
        hasActiveContract: hasPinned || hasPlan,
        summaryNote: event.type === 'compaction/summary' ? 'summary committed.' : 'compaction ended.',
      });
      statusTracker.recordIntervention(rootIdFor(targetAgent ?? { id: session.id }), {
        kind: 'compaction',
        source: 'session/event',
        actor: agentKey,
        decision: 'observed',
        code: event.type === 'compaction/summary' ? 'COMPACTION_SUMMARY' : 'COMPACTION_END',
        evidence: 'host_observed',
      });
    }
  });

  // Child boundary injection + mid-task dynamic runtime signals via DSH systemPrompt.context.
  ctx.inject(['systemPrompt'], (scope) => {
    if (typeof scope.systemPrompt?.context !== 'function') return;
    scope.systemPrompt.context({
      name: 'gih:child-boundary',
      order: 126,
      interpolate: false,
      required: false,
      text: ({ agent }) => correlation.renderChildBoundaryContext(agent),
    });
    scope.systemPrompt.context({
      name: 'gih:runtime',
      order: 128,
      interpolate: false,
      required: false,
      text: (arg) => signals.render(arg?.agent?.id ?? 'default', { isRequestRender: !arg?.toolStep }),
    });
  });

  // Human-facing /gih-status slash command (NEVER a 10th model tool!).
  const buildStatusForAgent = (agent) => {
    const liveMode = syncAdmissionPolicy();
    const rootId = rootIdFor(agent);
    const rootSession =
      sessions.get(agent)?.rt ??
      [...activeAgents].map((a) => sessions.get(a)?.rt).find((r) => r?.organization?.rootSessionId === rootId) ??
      null;
    const probe = probeHostRuntimeCapabilities(ctx, agent, {
      effectiveMode: admission.getEffectiveMode(liveMode.runtimeIntegration),
      hostVersion,
    });
    let tokenPressure = null;
    const tm = getSvc('tokenMeter');
    if (tm && typeof tm.contextPressure === 'function' && agent?.session) {
      try {
        tokenPressure = tm.contextPressure(agent.session);
      } catch {
        tokenPressure = null;
      }
    }
    const qualWin = rootSession?.workBatch?.getLatestQualificationWindow?.(null, { complete: true }) ?? null;
    return statusTracker.buildSnapshot({
      rootId,
      pluginVersion: PLUGIN_VERSION,
      hostVersion: probe.hostVersion,
      epoch: admission.policyGen,
      mode: liveMode.workMode,
      resourcePreference: liveMode.resourcePreference,
      requested: liveMode.runtimeIntegration,
      effective: admission.getEffectiveMode(liveMode.runtimeIntegration),
      coverage: probe.coverage,
      nativeRuns: correlation.getStats(rootId),
      memory: projectMemory.getStatusString(),
      firstQualifiedMs: qualWin?.firstQualifiedDeliveryMs ?? null,
      toolNaming: toolNameMap.toSummary(),
      hints: signals.getHistory(agent?.id ?? rootId),
      tokenPressure,
      mcpServers: probe.mcpServers,
      teamEnabled: probe.teamEnabled,
    });
  };

  ctx.inject(['commands'], (scope) => {
    if (typeof scope.commands?.register !== 'function') return;
    const candidates = ['gih-status', 'gih-runtime-status'];
    for (const cmdName of candidates) {
      try {
        scope.commands.register({
          definitionId: `@gih-dsh/bundle:${cmdName}`,
          name: cmdName,
          description: 'Show GIH-DSH runtime status, coverage boundaries, and interventions (human-only)',
          input: { hint: '[json|memory|forget-memory <id>|clear-memory]' },
          recordInput: false,
          handler: async (invocation) => {
            const rawArg = (invocation.rawInput ?? '').trim();
            const arg = rawArg.toLowerCase();
            if (arg === 'memory') {
              const wd = getSvc('workingDirectory');
              const rootDir = wd?.get?.(invocation.agent) ?? process.cwd();
              const facts = await projectMemory.listFacts({ projectRoot: rootDir });
              return {
                kind: 'success',
                text: JSON.stringify({ mode: projectMemory.getStatusString(), count: facts.length, facts }, null, 2),
              };
            }
            if (arg.startsWith('forget-memory ')) {
              const id = rawArg.slice('forget-memory '.length).trim();
              if (!id) return { kind: 'success', text: 'Usage: /gih-status forget-memory <id>' };
              const res = await projectMemory.forgetFact(id);
              return {
                kind: 'success',
                text: res.ok
                  ? `Forgot project memory entry '${id}' (deleted=${res.deleted}, epoch=${res.memoryEpoch}).`
                  : `Project memory entry not deleted (${res.code}).`,
              };
            }
            if (arg === 'clear-memory') {
              const wd = getSvc('workingDirectory');
              const rootDir = wd?.get?.(invocation.agent) ?? process.cwd();
              const cleared = await projectMemory.clearProject(rootDir);
              return {
                kind: 'success',
                text: cleared.ok
                  ? `Cleared ${cleared.cleared} project memory entries (epoch=${cleared.memoryEpoch}).`
                  : `Project memory not cleared (${cleared.code}).`,
              };
            }
            const snap = buildStatusForAgent(invocation.agent);
            if (arg === 'json') {
              return { kind: 'success', text: JSON.stringify(snap, null, 2) };
            }
            return { kind: 'success', text: formatHumanStatus(snap) };
          },
        });
        statusCommandName = cmdName;
        break;
      } catch {
        // Collision with peer plugin command: try fallback name without hijacking peer.
      }
    }
  });

  if (initialMode.skillPolicy.registerSkills) {
    ctx.inject(['skills'], (scope) => {
      const prepared = shared.discoveredSkills.skills.map((skill) => {
        const { body } = shared.ecosystemBridge.parseSkillFrontmatter(readFileSync(skill.filePath, 'utf8'));
        return {
          name: skill.name,
          description: toolNameMap.rewriteGihTemplate(skill.description),
          source: 'bundled',
          content: toolNameMap.rewriteGihTemplate(body),
          ...(skill.whenToUse ? { whenToUse: toolNameMap.rewriteGihTemplate(skill.whenToUse) } : {}),
          invocation: { modelInvocable: !skill.disableModelInvocation, userInvocable: skill.userInvocable },
        };
      });

      if (typeof scope.skills.registerProvider === 'function') {
        const byName = new Map(prepared.map((s) => [s.name, s]));
        scope.skills.registerProvider(() => ({
          name: 'gih-dsh-bundled',
          async list() {
            return prepared.map((s) => ({
              name: s.name,
              description: s.description,
              ...(s.whenToUse ? { whenToUse: s.whenToUse } : {}),
              invocation: s.invocation,
              source: 'bundled',
              provider: 'gih-dsh-bundled',
              // Standard DSH BUNDLED_SKILL_RANK (600) so project/runtime/user same-name skills always take precedence.
              rank: 600,
              locator: s.name,
            }));
          },
          async get(candidate) {
            const def = byName.get(candidate?.locator ?? candidate?.name);
            if (!def) return undefined;
            return { ...def, provider: 'gih-dsh-bundled' };
          },
        }));
      } else {
        for (const def of prepared) {
          scope.skills.register(def);
        }
      }
    });
  }

  ctx.effect(() => () => {
    detachProviderHost();
    detachPeerHost();
    peerDescriptors.clear();
    admission.dispose();
    correlation.dispose();
    signals.dispose();
    statusTracker.dispose();
    void projectMemory.close();
    runtimeInterventions.clear();
    shared.dispose();
    for (const agent of activeAgents) {
      const s = sessions.get(agent);
      if (s) {
        s.rt.organization.reviewSession?.dispose();
        s.rt.organization.collaboration.dispose();
        s.rt.experience.dispose();
        s.rt.dispose();
      }
    }
    activeAgents.clear();
    pendingSubagentEvents.length = 0;
    times.clear();
    traceTokens.clear();
    parentTraceByCallId.clear();
    callDiagnostics.clear();
  });
}

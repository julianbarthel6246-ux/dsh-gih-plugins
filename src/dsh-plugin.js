/**
 * DSH 0.3.0-rc.5 / 0.4.0-rc.2 boundary (GIH-DSH v3.1). Only this entrypoint requires DSH.
 * Share definitions, never mutable memory, tools, budgets or experience across Agents.
 * Supports per-Agent live workMode binding (autonomous/assisted/guided + legacy modes),
 * zero forced startup workflows, and bounded DSH native collaboration observation.
 */
import { defineTool, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { attachLocalProviderHost, optionalTools, registerOptionalTool, wrapLocalTool } from './local-tools.js';
import { ALL_META_TOOLS, resolveMode, unwrapConfig, WORK_MODE_COPY, JUDGMENT_INDEPENDENCE_PRINCIPLE } from "./work-mode.js";
import { DSH_COLLAB_TOOLS, probeHostCollaborationCapabilities } from './dsh-collaboration.js';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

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
  const initialMode = resolveMode(rawConfig, { strict: true });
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

  function resolveCurrentMode() {
    return resolveMode(rawConfig, { strict: false });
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

  // Pre-compile meta tool definitions once (plus single-mode cap_discover with openManager).
  const metaDefs = new Map();
  let singleDiscoverDef = null;

  function makeMetaExecutor(name) {
    return async (args, exec) => {
      const mode = modeFor(exec.agent);
      const { rt } = sessionFor(exec.agent);
      const expectedDef = name === 'cap_discover' && mode.singleEntry ? singleDiscoverDef : metaDefs.get(name);
      const isEntry = mode.entryTools.includes(name);
      if (!isEntry && getScoped(name, exec.agent) !== expectedDef) {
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
        return status;
      }
      if (name === 'ctx_manage' && args.action === 'status') {
        return { ...rt.contextBridge.getContextStatus(), scope: 'estimated_admitted_messages_only' };
      }
      const declaredInCurrentStep = exec.toolStep
        ? new Set((exec.toolStep.declarations ?? []).map((d) => d.name))
        : null;
      const result = await rt.adapter.dynamicTools.get(name).execute(args, { ...exec, declaredInCurrentStep });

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
    const raw = shared.adapter.dynamicTools.get(name);
    const def = compile(raw, makeMetaExecutor(name));
    owned.add(def);
    metaDefs.set(name, def);

    if (name === 'cap_discover') {
      const basePromptsDisabled =
        baseConfig?.injectL0Overview === false || baseConfig?.enableProactiveHints === false;
      const singleRaw = {
        ...raw,
        description: basePromptsDisabled
          ? WORK_MODE_COPY.autonomous.capDiscoverDescriptionBase
          : WORK_MODE_COPY.autonomous.capDiscoverDescription,
        parameters: {
          openManager: { type: 'boolean', description: '显式请求在下个步骤打开 org_manage。默认仅查询。' },
          ...raw.parameters,
        },
      };
      singleDiscoverDef = compile(singleRaw, makeMetaExecutor('cap_discover'));
      owned.add(singleDiscoverDef);
    }
  }

  const sessionFor = (agent) => {
    let s = sessions.get(agent);
    if (!s) {
      const mode = modeFor(agent);
      const agentConfig = {
        ...baseConfig,
        workMode: mode.workMode === 'dual' || mode.workMode === 'off' ? undefined : mode.workMode,
        bootstrapMode: mode.effectiveBootstrapMode,
      };
      const rt = createRuntime(null, agentConfig, shared);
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
      rt.organization.hostCapabilityProvider = (exec) => {
        const declared =
          exec?.declaredInCurrentStep instanceof Set
            ? exec.declaredInCurrentStep
            : new Set((ctx.tools.getAll(agent) ?? []).map((d) => d.name));
        const teamEnabled = ctx.get?.('agentTeams')?.isEnabled?.(agent) === true;
        return probeHostCollaborationCapabilities(declared, { teamEnabled, sessionQueryAvailable: Boolean(ctx.get?.('sessionQuery')) });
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
      if (history) rt.contextBridge.estimatedUsedTokens = history.estimate;
      s = { rt, mode };
      sessions.set(agent, s);
      activeAgents.add(agent);
      const matchedPending = [];
      for (let i = pendingSubagentEvents.length - 1; i >= 0; i--) {
        const ev = pendingSubagentEvents[i];
        const matchesParent =
          (ev.info?.parentSessionId && agent?.id && ev.info.parentSessionId === agent.id) ||
          (!ev.info?.parentSessionId && activeAgents.size === 1);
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
  function getScoped(name, agent) {
    const mode = modeFor(agent);
    if (mode.disabled) return undefined;

    if (mode.entryTools.includes(name)) {
      return name === 'cap_discover' && mode.singleEntry ? singleDiscoverDef : metaDefs.get(name);
    }

    const rt = agent && sessions.get(agent)?.rt;
    if (!rt) return undefined;

    if (mode.singleEntry && name === 'org_manage') {
      return rt.registry.get(name)?.state.visible ? metaDefs.get(name) : undefined;
    }
    if (!rt.organization.topology.activeTools.has(name)) return undefined;
    if (metaDefs.has(name)) {
      return rt.registry.get(name)?.state.visible ? metaDefs.get(name) : undefined;
    }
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
      for (const name of mode.entryTools) {
        const def = name === 'cap_discover' && mode.singleEntry ? singleDiscoverDef : metaDefs.get(name);
        if (def) {
          out.push(def);
          seen.add(name);
        }
      }
      const rt = agent && sessions.get(agent)?.rt;
      if (!rt) return out;
      if (mode.singleEntry && !seen.has('org_manage')) {
        const mgr = getScoped('org_manage', agent);
        if (mgr) {
          out.push(mgr);
          seen.add('org_manage');
        }
      }
      for (const name of rt.organization.topology.activeTools) {
        if (seen.has(name)) continue;
        const def = getScoped(name, agent);
        if (def) {
          out.push(def);
          seen.add(name);
        }
      }
      return out;
    },
  });

  // Monotonic denial. Do not spend GIH budgets on unrelated DSH tools.
  ctx.tools.guard((exec) => {
    if (!owned.has(exec.definition)) return;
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
  });

  // Independent bounded observation of DSH native collaboration tool results & GIH tool traces.
  ctx.on('tools/result', (exec, result) => {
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
    const isCollab = DSH_COLLAB_TOOLS.includes(exec.name);
    const s = isCollab ? sessionFor(exec.agent) : sessions.get(exec.agent);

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
    let delivered = false;
    for (const agent of activeAgents) {
      const s = sessions.get(agent);
      if (!s) continue;
      const matchesParent =
        (enriched.parentSessionId && agent?.id && enriched.parentSessionId === agent.id) ||
        (!enriched.parentSessionId && activeAgents.size === 1);
      if (!matchesParent) continue;
      delivered = true;
      if (kind === 'start') {
        s.rt.organization.collaboration.observeSubagentStart(enriched);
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
    const rt = sessions.get(agent)?.rt;
    const prevState = firstSteps.get(agent);
    const steps = (prevState?.steps ?? 0) + 1;
    const startupNoteSent = Boolean(prevState?.startupNoteSent);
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
    }

    let noteText = '';
    if (steps === 1 && !startupNoteSent && mode.promptPolicy.injectStartupNote && mode.promptPolicy.startupNote) {
      const alreadyHasPrinciple = (decision.messages ?? []).some((m) => {
        const content = Array.isArray(m?.content)
          ? m.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('')
          : typeof m?.content === 'string'
            ? m.content
            : '';
        return content.includes(JUDGMENT_INDEPENDENCE_PRINCIPLE);
      });
      noteText = alreadyHasPrinciple
        ? mode.promptPolicy.startupNote.replace(JUDGMENT_INDEPENDENCE_PRINCIPLE, '').trim()
        : mode.promptPolicy.startupNote;
    }

    // Store ONLY step/dedup counters, never raw user text.
    firstSteps.set(agent, {
      steps,
      estimate,
      startupNoteSent: startupNoteSent || Boolean(noteText),
    });

    if (!noteText) return decision;
    const info = createUserMessage({
      source: { kind: 'gih-dsh', form: 'catalog' },
      content: [{ type: 'text', text: noteText }],
    });
    return { ...decision, messages: [...decision.messages, info] };
  });

  ctx.on('agent/disposed', ({ agent }) => {
    const s = sessions.get(agent);
    if (s) {
      s.rt.organization.reviewSession?.dispose();
      s.rt.organization.collaboration.dispose();
      s.rt.experience.dispose();
      s.rt.dispose();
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

  if (initialMode.skillPolicy.registerSkills) {
    ctx.inject(['skills'], (scope) => {
      for (const skill of shared.discoveredSkills.skills) {
        const { body } = shared.ecosystemBridge.parseSkillFrontmatter(readFileSync(skill.filePath, 'utf8'));
        scope.skills.register({
          name: skill.name,
          description: skill.description,
          source: 'bundled',
          content: body,
          ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
          invocation: { modelInvocable: !skill.disableModelInvocation, userInvocable: skill.userInvocable },
        });
      }
    });
  }

  ctx.effect(() => () => {
    detachProviderHost();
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

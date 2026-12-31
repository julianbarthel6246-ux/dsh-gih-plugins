/**
 * DSH 0.3.0-rc.5 / 0.4.0-rc.2 boundary. Only this entrypoint requires DSH.
 * Share definitions, never mutable memory, tools, budgets or experience across Agents.
 */
import { defineTool, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import { L0_ENVIRONMENT_OVERVIEW } from './capability-awareness.js';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { attachLocalProviderHost, optionalTools, registerOptionalTool, wrapLocalTool } from './local-tools.js';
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

export async function mountDsh(ctx, config, createRuntime) {
  if (config.experienceStoragePath || config.ledgerStoragePath || config.storageBaseDir) {
    throw new Error('Shared paths are unsupported in multi-Agent mode. Use a per-Agent storage backend.');
  }
  if (config.allowTrustedLocalScripts || config.recordPayloads) {
    throw new Error('Trusted fixture flags are not available to the DSH plugin.');
  }
  // Bootstrap mode changes only the Agent-facing startup surface. Never install a task router.
  const bootstrapMode = config.bootstrapMode ?? (config.minimalBootstrap === true ? 'minimal' : 'full');
  if (bootstrapMode === 'off') {
    return;
  }
  const coreByMode = {
    __proto__: null,
    single: new Set(['cap_discover']),
    dual: new Set(['cap_discover', 'org_manage']),
    minimal: new Set(['cap_discover', 'cap_inspect', 'org_manage']),
    full: null,
  };
  if (!Object.hasOwn(coreByMode, bootstrapMode)) {
    throw new RangeError(`Invalid bootstrapMode '${bootstrapMode}'. Expected off | single | dual | minimal | full.`);
  }
  const core = coreByMode[bootstrapMode];
  const deferred = new Map();
  const sessions = new WeakMap();
  const activeAgents = new Set();
  // The SDK retains its old eager default. DSH defers catalogs until actual use.
  config = { ...config, lazyBootstrap: config.lazyBootstrap ?? true };
  const single = bootstrapMode === 'single';
  const shared = createRuntime(null, config);
  const firstSteps = new WeakMap();
  const compiled = new WeakMap();
  const owned = new WeakSet();
  const times = new Map();
  const traceTokens = new Map();
  const parentTraceByCallId = new Map();
  const callDiagnostics = new Map();

  // Maintainer-controlled local pure-compute providers (built-ins + runtime registrations).
  const localProviders = new Map(optionalTools.map((tool) => [tool.name, tool]));

  for (const provider of config.localProviders ?? []) localProviders.set(provider.name, provider);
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
      if (shared.mountedMetaTools.includes(wrapped.name) || optionalTools.some(t=>t.name===wrapped.name)
          || wrapped.name.startsWith('gih_user_') || (config.localProviders??[]).some(t=>t.name===wrapped.name)) {
        throw new Error('Reserved GIH provider name: ' + wrapped.name);
      }
      const token = Symbol(wrapped.name);
      localProviders.set(wrapped.name, { ...toolDef, _providerToken: token });

      for (const agent of activeAgents) {
        const s = sessions.get(agent);
        if (!s) continue;
        const wasVisible = s.rt.organization.topology.activeTools.has(wrapped.name);
        registerOptionalTool(s.rt.adapter, s.rt.registry, toolDef, { replace: true });
        if (wasVisible) {
          s.rt.registry.setState(wrapped.name, { visible: true });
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
        }
      };
    },
  });

  const sessionFor = (agent) => {
    let s = sessions.get(agent);
    if (!s) {
      // A definition and state store only. All dispatch goes through DSH.
      const rt = createRuntime(null, config, shared);
      for (const [provName, provDef] of localProviders) {
        if (provDef._providerToken) {
          registerOptionalTool(rt.adapter, rt.registry, provDef, { replace: true });
        }
      }
      for (const id of deferred.keys()) {
        const entry = rt.registry.get(id);
        const binding = single && id === 'org_manage' ? 'meta' : 'deferred';
        rt.registry.register({ ...entry, binding, lifecycle_state: undefined, state: { ...entry.state, visible: false } });
      }
      rt.organization.validateSchema = validateJsonSchemaValue;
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
      s = { rt };
      sessions.set(agent, s);
      activeAgents.add(agent);
    }
    return s;
  };

  // Stable identity is essential: a ToolStep compares the exact captured object.
  function getScoped(name, agent) {
    const rt = agent && sessions.get(agent)?.rt;
    if (single && name === 'org_manage') {
      return rt?.registry.get(name)?.state.visible ? deferred.get(name) : undefined;
    }
    if (!rt?.organization.topology.activeTools.has(name)) return undefined;
    const raw = rt.adapter.dynamicTools.get(name);
    if (!raw || !rt.registry.get(name)?.state.visible) return undefined;
    if (deferred.has(name)) return deferred.get(name);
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
      const rt = agent && sessions.get(agent)?.rt;
      if (!rt) return [];
      const active = Array.from(rt.organization.topology.activeTools, name => getScoped(name, agent)).filter(Boolean);
      if (single && getScoped('org_manage',agent)) active.unshift(deferred.get('org_manage'));
      return active;
    },
  });

  for (const name of shared.mountedMetaTools) {
    const raw = shared.adapter.dynamicTools.get(name);
    const definition = compile(raw, async (args, exec) => {
      const { rt } = sessionFor(exec.agent);
      if (deferred.has(name) && getScoped(name, exec.agent) !== definition) {
        const err = new Error('Tool withdrawn');
        err.gihDiagnostic = { stage: 'availability', code: 'TOOL_WITHDRAWN', fieldPath: name, retryable: false, executed: false };
        throw err;
      }
      if (HOST_SYNC_META_TOOLS.has(name)) {
        // Only project the exact declarations accessible through this Agent's root.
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
        return status;
      }
      if (name === 'ctx_manage' && args.action === 'status') {
        return { ...rt.contextBridge.getContextStatus(), scope: 'estimated_admitted_messages_only' };
      }
      const declaredInCurrentStep = exec.toolStep
        ? new Set((exec.toolStep.declarations ?? []).map((d) => d.name))
        : null;
      const result = await rt.adapter.dynamicTools.get(name).execute(args, { ...exec, declaredInCurrentStep });
      // One explicit bootstrap bit, never a general dispatch-by-name backdoor.
      if (single && name === 'cap_discover' && result.ok !== false) {
        if (args.openManager === true) rt.registry.setState('org_manage', {visible:true});
        const visible = rt.registry.get('org_manage').state.visible;
        result.manager = !visible ? 'closed' : declaredInCurrentStep?.has('org_manage') ? 'declared' : 'pending_next_step';
        for (const item of result.capabilities) {
          if (item.id === 'org_manage') item.state.visible = visible;
          if (item.next?.tool === 'org_manage' && result.manager !== 'declared') {
            item.next = visible ? 'pending_next_step' : {tool:'cap_discover',args:{openManager:true}};
          }
        }
      }
      if (single && name === 'org_manage' && args.action === 'shed' && result.ok) {
        rt.registry.setState('org_manage', {visible:false});
        result.manager = 'closed';
      }
      return result;
    });
    owned.add(definition);

    if (core && !core.has(name)) deferred.set(name, definition);
    else ctx.tools.register(definition);
  }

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
    times.set(exec.token, performance.now());
    traceTokens.set(exec.token, `tr_${randomUUID().slice(0, 12)}`);
  });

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
    const s = sessions.get(exec.agent);
    if (!owned.has(exec.definition) && s?.rt.registry.get(exec.name)?.binding !== 'native') return;

    const effectiveDiag =
      diag ?? (result.isError ? extractSchemaDiagnostic(result.error?.message) : null);

    s?.rt.recordResult({
      name: exec.name,
      ok: !result.isError,
      value: result.value,
      traceId,
      parentTraceId,
      diagnostic: effectiveDiag,
      durationMs: start === undefined ? 0 : Math.round(performance.now() - start),
    });
  });

  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    // A direct answer should not instantiate an Agent's entire private search index.
    const rt = sessions.get(agent)?.rt;
    const prevState = firstSteps.get(agent);
    const steps = (prevState?.steps ?? 0) + 1;
    let lastHintedUserText = prevState?.lastHintedUserText ?? null;
    const estimate = decision.messages.reduce(
      (sum, msg) => sum + shared.contextBridge.estimateTokens(JSON.stringify(msg)),
      0
    );
    if (rt) {
      rt.adapter.advanceStep();
      rt.contextBridge.estimatedUsedTokens = estimate;
    }
    const notes = [];
    if (config.injectL0Overview !== false && steps === 1) {
      notes.push(
        single ? '已挂载 GIH-DSH（single 模式，默认开启主动协作）。除纯寒暄或单行常识问答外，请第一步直接调用 cap_discover({"installedOnly":true,"openManager":true}) 核对能力并解锁 org_manage，按需启用工具与知识检索。仅纯寒暄或单行常识问答可直接作答。'
        : bootstrapMode === 'dual' ? '已挂载 GIH-DSH（dual 模式，默认开启主动协作）。除纯寒暄或单行常识问答外，请第一步直接调用 cap_discover({"installedOnly":true}) 查工具与知识，按需用 org_manage 启用 cap_inspect、org_knowledge_query 或其他工具（下一步可用）。仅纯寒暄或单行常识问答可直接作答。'
        : Boolean(core)
          ? '已挂载 GIH-DSH（minimal 模式，默认开启主动协作）。除纯寒暄或单行常识问答外，请第一步直接调用 cap_discover({"installedOnly":true}) 核对可用能力、用 cap_inspect 查用法。reference 仅供参考，native 由宿主裁定。按需查 kind=gih-meta、installedOnly=true、limit=9（含知识、预检、组合、记忆与经验），按 next 提示用 org_manage 启用。仅纯寒暄或单行常识问答可直接作答。'
          : L0_ENVIRONMENT_OVERVIEW
      );
    }
    const lastMsg = decision.messages.at(-1);
    if (config.enableProactiveHints && (steps === 1 || lastMsg?.source?.kind === 'user')) {
      const user = decision.messages.filter((m) => m.source?.kind === 'user').at(-1);
      const text = Array.isArray(user?.content)
        ? user.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ')
        : (typeof user?.content === 'string' ? user.content : '');
      const sliced = text?.slice(0, 2048) ?? '';
      if (sliced && sliced !== lastHintedUserText) {
        const hint = (rt ?? shared).awareness.suggestForContext(sliced, { bootstrapMode });
        if (hint) notes.push(hint.note, ...hint.candidates);
        lastHintedUserText = sliced;
      }
    }
    firstSteps.set(agent, { steps, estimate, lastHintedUserText });
    if (!notes.length) return decision;
    const info = createUserMessage({
      source: { kind: 'gih-dsh', form: 'catalog' },
      content: [{ type: 'text', text: notes.join('\n') }],
    });
    return { ...decision, messages: [...decision.messages, info] };
  });

  ctx.on('agent/disposed', ({ agent }) => {
    sessions.get(agent)?.rt.dispose();
    sessions.delete(agent);
    activeAgents.delete(agent);
    firstSteps.delete(agent);
  });

  if (config.registerSkills ?? (bootstrapMode === 'full' || bootstrapMode === 'minimal')) {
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
    for (const agent of activeAgents) sessions.get(agent)?.rt.dispose();
    activeAgents.clear();
    times.clear();
    traceTokens.clear();
    parentTraceByCallId.clear();
    callDiagnostics.clear();
  });
}

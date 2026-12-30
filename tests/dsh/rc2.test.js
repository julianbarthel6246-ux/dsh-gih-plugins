import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import * as plugin from '../../src/index.js';

async function setup(t, options = {}, config = {}) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await mountAgentLoopTestDependencies(ctx, options);
  await ctx.plugin(SkillRegistry);
  const pluginFiber = ctx.plugin(plugin, config);
  await pluginFiber;
  const h = await mountAgentLoopTestHarness(ctx);
  const a = await h.create('rc2-agent-a');
  const b = await h.create('rc2-agent-b');
  let seq = 0;
  async function call(agent, name, args = {}, toolStep = ToolStep.capture(ctx.tools, agent)) {
    const out = await ctx.tools.execute({
      agent,
      toolStep,
      signal: AbortSignal.timeout(5000),
      calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: 'rc2-' + (++seq) }],
    });
    return out.results[0].result;
  }
  async function value(...args) {
    const result = await call(...args);
    assert.equal(result.isError, false, JSON.stringify(result.error));
    assert.deepEqual(JSON.parse(result.content[0].text), result.value);
    return result.value;
  }
  return { ctx, a, b, call, value, pluginFiber };
}

test('RC2 / P0.1 cap_dry_run pre-checks cap_create without registering, and catches structural step errors', async (t) => {
  const { ctx, a, value } = await setup(t);
  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize', 'gih_word_stats'] } });

  const badRecipe = {
    kind: 'composite_tool',
    name: 'gih_user_dry_bad',
    purpose: 'bad wiring',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: 'gih_tokenize', fromKey: 'tok', inputKey: 'input', outputKey: 'tok2' },
    ],
  };
  const dryBad = await value(a, 'cap_dry_run', { id: 'cap_create', args: badRecipe });
  assert.equal(dryBad.ok, false);
  assert.equal(dryBad.executed, false);
  assert.equal(dryBad.stage, 'compose');
  assert.equal(dryBad.code, 'INCOMPATIBLE_PORT');
  assert.equal(dryBad.stepIndex, 1);
  assert.deepEqual(dryBad.missing, ['input.text']);
  assert.deepEqual(dryBad.unexpected, ['input.words']);
  assert.equal(ctx.tools.get(badRecipe.name, a), undefined);

  const goodRecipe = {
    kind: 'composite_tool',
    name: 'gih_user_dry_good',
    purpose: 'good wiring',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: 'gih_word_stats', fromKey: 'tok', inputKey: 'input', outputKey: 'counts' },
    ],
  };
  const dryGood = await value(a, 'cap_dry_run', { id: 'cap_create', args: goodRecipe });
  assert.equal(dryGood.ok, true);
  assert.equal(dryGood.status, 'compatible');
  assert.equal(dryGood.executed, false);
  assert.equal(ctx.tools.get(goodRecipe.name, a), undefined);

  // Silent no-op: fromKey without inputKey
  const silentNoop = await value(a, 'cap_create', {
    kind: 'composite_tool',
    name: 'gih_user_noop',
    purpose: 'noop',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: 'gih_word_stats', fromKey: 'tok', outputKey: 'counts' },
    ],
  });
  assert.equal(silentNoop.ok, false);
  assert.equal(silentNoop.code, 'INVALID_STEP_BINDING');

  // Duplicate outputKey
  const dupOut = await value(a, 'cap_create', {
    kind: 'composite_tool',
    name: 'gih_user_dup',
    purpose: 'dup',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: 'gih_word_stats', fromKey: 'tok', inputKey: 'input', outputKey: 'tok' },
    ],
  });
  assert.equal(dupOut.ok, false);
  assert.equal(dupOut.code, 'DUPLICATE_OUTPUT_KEY');

  // Dangling fromKey
  const dangling = await value(a, 'cap_create', {
    kind: 'composite_tool',
    name: 'gih_user_dangling',
    purpose: 'dangling',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: 'gih_word_stats', fromKey: 'missing_key', inputKey: 'input', outputKey: 'counts' },
    ],
  });
  assert.equal(dangling.ok, false);
  assert.equal(dangling.code, 'DANGLING_FROM_KEY');

  // staticArgs conflict with inputKey
  const staticConflict = await value(a, 'cap_create', {
    kind: 'composite_tool',
    name: 'gih_user_conflict',
    purpose: 'conflict',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', staticArgs: { input: { text: 'secret' } }, outputKey: 'tok' },
      { tool: 'gih_word_stats', fromKey: 'tok', inputKey: 'input', outputKey: 'counts' },
    ],
  });
  assert.equal(staticConflict.ok, false);
  assert.equal(staticConflict.code, 'STATIC_ARG_CONFLICT');
});

test('RC2 / P0.2 stateless learning-packet reader recovers failure cause without leaking canary user text', async (t) => {
  const { a, value, call } = await setup(t);
  const canary = 'CANARY_SECRET_TOKEN_987654321';
  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize', 'gih_word_stats'] } });

  // 1. Pre-registration miswiring failure -> attributed to cap_create
  const bad = await value(a, 'cap_create', {
    kind: 'composite_tool',
    name: 'gih_user_miswired',
    purpose: 'miswired',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: 'gih_tokenize', fromKey: 'tok', inputKey: 'input', outputKey: 'tok2' },
    ],
  });
  assert.equal(bad.ok, false);

  // 2. Runtime constraint failure with canary token in user input
  const overlong = `${canary} ` + 'x'.repeat(16050);
  const failCall = await call(a, 'gih_tokenize', { input: { text: overlong } });
  assert.equal(failCall.isError, true);

  // Stateless reader receives ONLY explicit learning packet outputs (zero prior conversation context)
  const createPacket = await value(a, 'cap_inspect', { id: 'cap_create', depth: 'learning' });
  const tokPacket = await value(a, 'cap_inspect', { id: 'gih_tokenize', depth: 'learning' });

  function statelessDiagnose(packet) {
    const trace = packet.recent_factual_traces.at(-1);
    return {
      stepIndex: trace.stepIndex ?? null,
      fieldPath: trace.fieldPath ?? null,
      code: trace.code ?? null,
      stage: trace.stage ?? null,
      executed: trace.executed,
      ok: trace.ok,
    };
  }

  const dCreate = statelessDiagnose(createPacket);
  assert.equal(dCreate.stepIndex, 1);
  assert.equal(dCreate.fieldPath, 'input.text');
  assert.equal(dCreate.code, 'INCOMPATIBLE_PORT');
  assert.equal(dCreate.executed, false);
  assert.equal(dCreate.ok, false);

  const dTok = statelessDiagnose(tokPacket);
  assert.equal(dTok.fieldPath, 'input.text');
  assert.equal(dTok.code, 'RUNTIME_CONSTRAINT_VIOLATION');
  assert.equal(dTok.executed, true);
  assert.equal(dTok.ok, false);

  // Canary user text must never appear in traces or diagnostics
  assert.equal(JSON.stringify(createPacket).includes(canary), false);
  assert.equal(JSON.stringify(tokPacket).includes(canary), false);
});

test('RC2 / P0.2 native tool returning found=false is not falsely treated as execution failure', async (t) => {
  const { ctx, a, value } = await setup(t);
  ctx.tools.register(
    defineTool({
      name: 'native_lookup',
      description: 'Native lookup returning found=false on zero hits',
      parameters: { q: { type: 'string', required: true } },
      output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute() {
        return { found: false, items: [] };
      },
    })
  );
  // Sync native tool into registry
  await value(a, 'cap_discover', { query: 'native_lookup', installedOnly: true });
  const res = await value(a, 'native_lookup', { q: 'nothing' });
  assert.equal(res.found, false);

  const packet = await value(a, 'cap_inspect', { id: 'native_lookup', depth: 'learning' });
  const trace = packet.recent_factual_traces.at(-1);
  assert.equal(trace.delivered, true);
  assert.equal(trace.execution_ok, true);
  assert.equal(trace.business_ok, 'unknown');
  assert.equal(trace.ok, true);
});

test('RC2 / P0.3 CJK, multibyte, empty input, returnKeys, legacyFullState, and oversized final output', async (t) => {
  const { a, value } = await setup(t);
  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize', 'gih_word_stats'] } });

  const recipe = {
    kind: 'composite_tool',
    name: 'gih_user_cjk_stats',
    purpose: 'cjk & empty test',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: 'gih_word_stats', fromKey: 'tok', inputKey: 'input', outputKey: 'counts' },
    ],
  };
  assert.equal((await value(a, 'cap_create', recipe)).ok, true);

  // Empty input
  const emptyOut = await value(a, recipe.name, { input: { text: '   ' } });
  assert.deepEqual(emptyOut.outputs, { counts: { total: 0, unique: 0 } });

  // CJK + multibyte emoji
  const cjkOut = await value(a, recipe.name, { input: { text: '你好 世界 你好 🚀 🚀' } });
  assert.deepEqual(cjkOut.outputs, { counts: { total: 5, unique: 3 } });

  // Explicit returnKeys selecting both steps
  const multi = await value(a, 'cap_create', {
    ...recipe,
    name: 'gih_user_multi_keys',
    returnKeys: ['tok', 'counts'],
  });
  assert.equal(multi.ok, true);
  const multiOut = await value(a, 'gih_user_multi_keys', { input: { text: 'Alpha beta' } });
  assert.deepEqual(Object.keys(multiOut.outputs).sort(), ['counts', 'tok']);
  assert.equal('input' in multiOut.outputs, false);

  // Explicit legacyFullState opt-in
  const legacy = await value(a, 'cap_create', {
    ...recipe,
    name: 'gih_user_legacy_state',
    legacyFullState: true,
  });
  assert.equal(legacy.ok, true);
  const legacyOut = await value(a, 'gih_user_legacy_state', { input: { text: 'Alpha beta' } });
  assert.deepEqual(Object.keys(legacyOut.outputs).sort(), ['counts', 'input', 'tok']);

  // Oversized final output (enforced by UTF-8 byte cap before rendering; never corrupts JSON)
  const capped = await value(a, 'cap_create', {
    kind: 'composite_tool',
    name: 'gih_user_capped',
    purpose: 'oversized output test',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: 'gih_word_stats', fromKey: 'tok', inputKey: 'input', outputKey: 'counts' },
    ],
    returnKeys: ['tok', 'counts'],
    maxOutputBytes: 256,
  });
  assert.equal(capped.ok, true);
  const overflow = await value(a, 'gih_user_capped', { input: { text: '你好世界 '.repeat(200) } });
  assert.equal(overflow.ok, false);
  assert.equal(overflow.code, 'OUTPUT_TOO_LARGE');
  assert.equal(overflow.truncated, true);
  assert.ok(overflow.actualBytes > 256);
  assert.equal(overflow.maxBytes, 256);
  assert.equal(overflow.retrieval.available, false);
});

test('RC2 / P1 cursor pagination, stale cursor invalidation, host shadowing, pending_next_step, and cross-agent isolation', async (t) => {
  const { ctx, a, b, value } = await setup(t);

  // Paginate with cursor
  const page1 = await value(a, 'cap_discover', { limit: 3 });
  assert.equal(page1.returned, 3);
  assert.equal(page1.hasMore, true);
  assert.ok(typeof page1.nextCursor === 'string' && page1.nextCursor.length > 0);
  const page2 = await value(a, 'cap_discover', { limit: 3, cursor: page1.nextCursor });
  assert.equal(page2.totalMatched, page1.totalMatched);
  assert.equal(page2.returned, 3);
  const ids1 = new Set(page1.capabilities.map((c) => c.id));
  assert.ok(page2.capabilities.every((c) => !ids1.has(c.id)));

  // Host adds a tool shadowing a reference capability -> invalidates old cursor
  const shadowId = 'data.sql.duckdb';
  const disposeShadow = ctx.tools.register(
    defineTool({
      name: shadowId,
      description: 'Live host DuckDB',
      parameters: { sql: { type: 'string', required: true } },
      output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute() {
        return { rows: [] };
      },
    })
  );
  const stale = await value(a, 'cap_discover', { limit: 3, cursor: page1.nextCursor });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE_CURSOR');
  const shadowedInspect = await value(a, 'cap_inspect', { id: shadowId });
  assert.equal(shadowedInspect.binding, 'native');
  assert.equal(shadowedInspect.lifecycle.authorization, null);

  // Withdraw host tool -> reference restored
  disposeShadow();
  const restoredInspect = await value(a, 'cap_inspect', { id: shadowId });
  assert.equal(restoredInspect.binding, 'reference');
  assert.equal(restoredInspect.state.installed, false);

  // pending_next_step within same ToolStep vs ready in next ToolStep + cross-agent isolation
  const sameStep = ToolStep.capture(ctx.tools, a);
  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize'] } }, sameStep);
  const inSameStep = await value(a, 'cap_inspect', { id: 'gih_tokenize' }, sameStep);
  assert.equal(inSameStep.lifecycle.activation_requested, true);
  assert.equal(inSameStep.lifecycle.declared_in_current_step, false);
  assert.equal(inSameStep.next, 'pending_next_step');

  const nextStep = ToolStep.capture(ctx.tools, a);
  const inNextStep = await value(a, 'cap_inspect', { id: 'gih_tokenize' }, nextStep);
  assert.equal(inNextStep.lifecycle.declared_in_current_step, true);
  assert.equal(inNextStep.next, 'use_if_declared_for_current_step');

  // Agent B cannot see Agent A's activation
  const inAgentB = await value(b, 'cap_inspect', { id: 'gih_tokenize' });
  assert.equal(inAgentB.state.visible, false);
  assert.equal(inAgentB.lifecycle.activation_requested, false);
});

test('RC2 / Section 4 unfamiliar runtime pure-compute provider: discover, compose, execute, withdraw, and contract-change block', async (t) => {
  const { ctx, a, value, call } = await setup(t);
  const fixtureToolName = 'fixture_longest_word_count';
  let execCalls = 0;

  // Maintainer registers unfamiliar pure-compute provider at runtime (not hardcoded anywhere)
  const disposeV1 = plugin.registerLocalProvider(ctx, {
    name: fixtureToolName,
    version: '1.0.0',
    description: '统计 words 数组中最大词长 maxLength 与达到该最大词长的并列词数 count。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          words: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['maxLength', 'count'],
      additionalProperties: false,
      properties: {
        maxLength: { type: 'integer', minimum: 0 },
        count: { type: 'integer', minimum: 0 },
      },
    },
    async execute({ input }) {
      execCalls += 1;
      const words = input.words;
      if (words.length === 0) return { maxLength: 0, count: 0 };
      const maxLength = Math.max(...words.map((w) => [...w].length));
      const count = words.filter((w) => [...w].length === maxLength).length;
      return { maxLength, count };
    },
  });

  // 1. Discover & inspect via public interfaces
  const found = await value(a, 'cap_discover', { query: '最大词长', installedOnly: true });
  assert.ok(found.capabilities.some((c) => c.id === fixtureToolName));

  const inspected = await value(a, 'cap_inspect', { id: fixtureToolName, depth: 'full' });
  assert.deepEqual(inspected.authoritative_contract.interface.inputs.properties.input.required, ['words']);
  assert.deepEqual(inspected.authoritative_contract.interface.outputs.required, ['maxLength', 'count']);

  // 2. Activate & compose with gih_tokenize
  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize', fixtureToolName] } });
  const compositeName = 'gih_user_longest_tie';
  const created = await value(a, 'cap_create', {
    kind: 'composite_tool',
    name: compositeName,
    purpose: 'tokenize then find max word length and tie count',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'tok' },
      { tool: fixtureToolName, fromKey: 'tok', inputKey: 'input', outputKey: 'longest' },
    ],
  });
  assert.equal(created.ok, true);
  assert.equal(created.status, 'compatible');

  // 3. Execute on "red blue gold" -> maxLength: 4, count: 2
  const out = await value(a, compositeName, { input: { text: 'red blue gold' } });
  assert.deepEqual(out.outputs, { longest: { maxLength: 4, count: 2 } });
  assert.equal(execCalls, 1);

  // Record an experience linked to v1 trace
  const v1Packet = await value(a, 'cap_inspect', { id: fixtureToolName, depth: 'learning' });
  const v1Trace = v1Packet.recent_factual_traces.at(-1);
  assert.ok(v1Trace.parent_trace_id, 'child member trace should correlate with parent composite trace');
  await value(a, 'exp_record', {
    taskContext: 'longest word tie count',
    capabilityId: fixtureToolName,
    actionDescription: 'called with words array',
    observedResultDescription: 'returned maxLength=4, count=2',
    interpretationDescription: 'works on tokenized words',
    traceIds: [v1Trace.trace_id],
  });

  // 4. Withdraw unfamiliar member in same agent -> old composite stops BEFORE calling member
  disposeV1();
  const afterWithdraw = await call(a, compositeName, { input: { text: 'red blue gold' } });
  assert.equal(afterWithdraw.isError, true);
  assert.equal(execCalls, 1, 'withdrawn member must not be called');
  const compTraceWithdraw = (await value(a, 'cap_inspect', { id: compositeName, depth: 'learning' })).recent_factual_traces.at(-1);
  assert.equal(compTraceWithdraw.code, 'MEMBER_UNAVAILABLE');
  assert.equal(compTraceWithdraw.stepIndex, 1);
  assert.equal(compTraceWithdraw.executed, false);

  // 5. Re-register same name with incompatible numbers[] schema -> old composite MUST NOT silently continue
  let v2Calls = 0;
  const disposeV2 = plugin.registerLocalProvider(ctx, {
    name: fixtureToolName,
    version: '2.0.0',
    description: '改为接收 numbers 数组的新版本。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          numbers: { type: 'array', items: { type: 'number' }, required: true },
        },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['maxValue', 'count'],
      additionalProperties: false,
      properties: {
        maxValue: { type: 'number' },
        count: { type: 'integer', minimum: 0 },
      },
    },
    async execute({ input }) {
      v2Calls += 1;
      const maxValue = Math.max(...input.numbers);
      return { maxValue, count: input.numbers.filter((n) => n === maxValue).length };
    },
  });
  t.after(() => disposeV2());

  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: [fixtureToolName] } });
  const afterReregister = await call(a, compositeName, { input: { text: 'red blue gold' } });
  assert.equal(afterReregister.isError, true);
  assert.equal(v2Calls, 0, 're-registered member with changed contract must not be called by stale composite');

  const compTraceDrifted = (await value(a, 'cap_inspect', { id: compositeName, depth: 'learning' })).recent_factual_traces.at(-1);
  assert.equal(compTraceDrifted.code, 'MEMBER_CONTRACT_CHANGED');
  assert.equal(compTraceDrifted.stepIndex, 1);
  assert.equal(compTraceDrifted.executed, false);

  // Outdated v1 experience is flagged stale=true on v2 learning packet
  const v2Packet = await value(a, 'cap_inspect', { id: fixtureToolName, depth: 'learning' });
  assert.equal(v2Packet.has_stale_experiences, true);
  assert.equal(v2Packet.related_experiences[0].stale, true);
});

test('RC2 / Direct answer path completes with zero tool calls in AgentLoop', { timeout: 10000 }, async (t) => {
  const { ctx, a } = await setup(t);
  let callsMade = 0;
  class DirectAnswerProvider extends LlmAdapter {
    async *stream() {
      callsMade += 1;
      const block = { type: 'text', text: 'red blue gold 中最长词长度为 4（blue、gold），并列 2 个。' };
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['direct-offline'], new DirectAnswerProvider());
  a.model.select({ provider: 'direct-offline', model: 'fixture' });
  a.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'red blue gold 里最长词多长，有几个并列？' }] }));
  await a.whenIdle();
  assert.equal(callsMade, 1);
});

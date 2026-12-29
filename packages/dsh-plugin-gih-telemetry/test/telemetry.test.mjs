import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { HarnessError, ToolCallId, createAssistantMessage, createUserMessage, boundContextSummary } from '@deepseek-ai/dsh-llm';
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session';
import { SessionDataService, ArraySessionData } from '@deepseek-ai/dsh-session-data';
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools';
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native';
import * as telemetryPlugin from '../lib/index.js';
import { emptyTelemetryMetrics, foldGihTelemetryEvent } from '../lib/index.js';

class MemorySessionDataService extends SessionDataService {
  async createData(header, options = {}) {
    return new ArraySessionData(
      checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'),
      this,
    );
  }
}

function makeCall(id, name, args) {
  return { type: 'tool-call', id: ToolCallId(id), name, arguments: JSON.stringify(args) };
}

async function createRuntime() {
  const ctx = new Context();
  await ctx.plugin(MemorySessionDataService).await();
  await ctx.plugin(SessionStore).await();
  await ctx.plugin(SessionProjectionRegistry).await();
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(AgentRegistry).await();
  await ctx.plugin(ToolsService).await();
  await ctx.plugin(nativeRegistry).await();

  const data = await ctx.sessionData.create(SessionId('sess-tel-1'));
  const session = ctx.sessions.prepare(data, { mode: 'create' });
  ctx.sessions.enter(session);
  ctx.sessions.announce(session);

  const agent = { id: session.id, session, status: 'running', cancel() {} };
  await ctx.agents.register(agent);
  return { ctx, session, agent };
}

test('unit: CQRS projection fold returns exact same reference on unrelated events', () => {
  const initial = emptyTelemetryMetrics('s1');
  const unrelatedEvent = {
    seq: 0,
    time: Date.now(),
    type: 'turn/start',
    data: { turn: 1 },
  };
  const next = foldGihTelemetryEvent(initial, unrelatedEvent);
  assert.equal(Object.is(initial, next), true, 'unrelated event MUST preserve exact object reference');
});

test('real-Cordis integration: 0 model tokens, 0 registered tools, verifiedSkillReads, usage, zero-overhead ratio, JSONL sink & uninstall-safe replay', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gih-tel-int-'));
  const exportFile = path.join(tmp, 'ab-telemetry.jsonl');
  const { ctx, session, agent } = await createRuntime();

  try {
    const toolsBefore = ctx.tools.getAll().map((t) => t.name);
    await ctx
      .plugin(telemetryPlugin, {
        enabled: true,
        persistPluginRecords: true,
        exportPath: exportFile,
        armLabel: 'pilot-on',
      })
      .await();

    // Strictly ZERO tools registered by telemetry plugin!
    const toolsAfter = ctx.tools.getAll().map((t) => t.name);
    assert.deepEqual(toolsAfter, toolsBefore, 'gih-telemetry must register ZERO model-facing tools');

    ctx.tools.register(
      defineTool({
        name: 'skill',
        description: 'Skill loader',
        parameters: { name: { type: 'string', required: true } },
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { loaded: { type: 'boolean', required: true } } },
          render: () => [{ type: 'text', text: 'loaded' }],
        },
        async execute() {
          return { loaded: true };
        },
      }),
    );

    ctx.tools.register(
      defineTool({
        name: 'flaky_tool',
        description: 'Simulated timeout tool',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        async execute() {
          throw new HarnessError('timed out', 'TOOL_TIMEOUT');
        },
      }),
    );

    const ac = new AbortController();

    // Turn 1: healthy turn (1 skill read, 0 interventions)
    session.append('turn/start', { turn: 1 });
    const s1 = await ctx.tools.execute({
      calls: [makeCall('t1', 'skill', { name: 'gih-epistemology' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(s1.additionalContexts.length, 0, 'telemetry plugin must inject 0 contexts');

    session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'done turn 1' }],
          source: { provider: 'deepseek', model: 'deepseek-reasoner' },
        }),
        stream: [],
        usage: {
          inputTokens: 500,
          outputTokens: 120,
          cacheReadTokens: 200,
          reasoningTokens: 80,
          totalTokens: 820,
        },
      },
      { surfaceOp: 'append' },
    );
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });

    // Turn 2: timeout tool + simulated guard block -> 1 intervention turn
    session.append('turn/start', { turn: 2 });
    await ctx.tools.execute({
      calls: [makeCall('t2', 'flaky_tool', {})],
      agent,
      signal: ac.signal,
    });
    // Simulate a guard denial error observed on tools/result
    ctx.tools.guard((exec) =>
      exec.name === 'flaky_tool'
        ? { reason: 'blocked', info: { name: 'GihSideEffectGuardError', code: 'SIDE_EFFECT_RETRY_BLOCKED' } }
        : undefined,
    );
    await ctx.tools.execute({
      calls: [makeCall('t3', 'flaky_tool', {})],
      agent,
      signal: ac.signal,
    });
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } });
    // Flush deferred microtask plugin record appends
    await Promise.resolve();

    // Verify persisted ignorable plugin records
    const events = await session.readEvents();
    const metricsRecs = events
      .map((e) => pluginRecordOf(e))
      .filter((r) => r && r.type === 'plugin:gih-telemetry/metrics');
    assert.equal(metricsRecs.length, 2, 'should persist 1 metrics snapshot per turn/end');

    const finalSnap = metricsRecs[1].data;
    assert.equal(finalSnap.totalTurns, 2);
    assert.equal(finalSnap.totalToolCalls, 3);
    assert.equal(finalSnap.toolSuccessCount, 1);
    assert.equal(finalSnap.toolErrorCount, 2);
    assert.equal(finalSnap.toolTimeoutCount, 1);
    assert.deepEqual(finalSnap.verifiedSkillReads, ['gih-epistemology']);
    assert.equal(finalSnap.skillReadCount, 1);
    assert.equal(finalSnap.pluginInterventions, 1);
    assert.equal(finalSnap.interventionTurns, 1);
    assert.equal(finalSnap.healthyZeroOverheadRatio, 0.5);
    assert.deepEqual(finalSnap.servedModels, ['deepseek-reasoner']);
    assert.equal(finalSnap.usage.reasoningTokens, 80);
    assert.equal(finalSnap.usage.totalTokens, 820);

    // Verify JSONL sink output
    const lines = fs.readFileSync(exportFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[1].arm, 'pilot-on');
    assert.equal(lines[1].healthyZeroOverheadRatio, 0.5);

    // Verify UNINSTALL-SAFE REPLAY: checkSessionLog passes cleanly without telemetry plugin mounted!
    const replayed = checkSessionLog(session.id, session.header, events, undefined, 'snapshot');
    assert.equal(replayed.events.length, events.length);
  } finally {
    await ctx.fiber.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P1-2 & P1-7 regressions: dedupes same UserMessage across tools/result + user/message, seeds resumed sessions, and handles late sessionProjections mount', async () => {
  const ctx = new Context();
  await ctx.plugin(MemorySessionDataService).await();
  await ctx.plugin(SessionStore).await();
  const sysFiber = ctx.plugin(SystemPrompt);
  const agentFiber = ctx.plugin(AgentRegistry);
  const toolsFiber = ctx.plugin(ToolsService);
  const nativeFiber = ctx.plugin(nativeRegistry);

  // P1-7b: Register telemetryPlugin BEFORE SessionProjectionRegistry!
  const telFiber = ctx.plugin(telemetryPlugin, { enabled: true, persistPluginRecords: true });
  await ctx.plugin(SessionProjectionRegistry).await();
  await Promise.all([sysFiber.await(), agentFiber.await(), toolsFiber.await(), nativeFiber.await(), telFiber.await()]);
  // Allow nested ctx.inject(['sessionProjections'], ...) fiber to settle
  await new Promise((r) => setTimeout(r, 15));

  try {
    // 1. P1-2: Tool emitting a gih-* additionalContext message that is THEN admitted as a user/message counts STRICTLY ONCE!
    const noticeMsg = createUserMessage({
      content: [{ type: 'text', text: '[gih-side-effect-guard] Tool outcome is UNKNOWN_OR_PARTIAL' }],
      source: {
        kind: 'gih-side-effect-guard',
        form: 'notice',
        summary: boundContextSummary('UNKNOWN_OR_PARTIAL'),
      },
    });
    ctx.tools.register(
      defineTool({
        name: 'deploy',
        description: 'sim deploy',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        async execute() {
          throw new HarnessError('timed out', 'TOOL_TIMEOUT');
        },
      }),
    );
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const downstream = await next();
      if (exec.name === 'deploy' && result.isError) {
        return { ...downstream, additionalContexts: [noticeMsg, ...(downstream.additionalContexts ?? [])] };
      }
      return downstream;
    });

    const data1 = await ctx.sessionData.create(SessionId('sess-tel-dedup'));
    const session1 = ctx.sessions.prepare(data1, { mode: 'create' });
    ctx.sessions.enter(session1);
    ctx.sessions.announce(session1);
    const agent1 = { id: session1.id, session: session1, status: 'running', cancel() {} };
    await ctx.agents.register(agent1);

    const ac = new AbortController();
    session1.append('turn/start', { turn: 1 });
    await ctx.tools.execute({
      calls: [makeCall('d1', 'deploy', {})],
      agent: agent1,
      signal: ac.signal,
    });
    // Agent loop admits the exact same noticeMsg into the session as user/message
    session1.append('user/message', noticeMsg, { surfaceOp: 'append' });
    session1.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
    await new Promise((r) => setTimeout(r, 10));

    const events1 = await session1.readEvents();
    const snap1 = events1
      .map((e) => pluginRecordOf(e))
      .filter((r) => r && r.type === 'plugin:gih-telemetry/metrics')
      .at(-1)?.data;
    assert.ok(snap1);
    assert.equal(snap1.pluginInterventions, 1, 'same notice observed on tools/result and user/message MUST count strictly once');

    // Verify late-mounted SessionProjectionRegistry received gihTelemetry projection!
    const projected = ctx.sessionProjections.stateOf(session1, 'gihTelemetry');
    assert.ok(projected, 'late-mounted SessionProjectionRegistry must register gihTelemetry projection');
    assert.equal(projected.pluginInterventions, 1);

    // 2. P1-7a: Resume session seeded with events1 -> turn 2 continues cumulative counts (totalTurns === 2, not 1!)
    const data2 = await ctx.sessionData.create(SessionId('sess-tel-resumed'), undefined, { seed: events1 });
    const session2 = ctx.sessions.prepare(data2, { mode: 'restore' });
    ctx.sessions.enter(session2);
    ctx.sessions.announce(session2);
    // Allow async resume seed to settle
    await new Promise((r) => setTimeout(r, 10));

    session2.append('turn/start', { turn: 2 });
    session2.append('turn/end', { turn: 2, reason: { kind: 'completed' } });
    await new Promise((r) => setTimeout(r, 15));

    const events2 = await session2.readEvents();
    const snap2 = events2
      .map((e) => pluginRecordOf(e))
      .filter((r) => r && r.type === 'plugin:gih-telemetry/metrics')
      .at(-1)?.data;
    assert.ok(snap2);
    assert.equal(snap2.totalTurns, 2, 'resumed session must continue cumulative totalTurns');
    assert.equal(snap2.pluginInterventions, 1, 'resumed session must preserve prior pluginInterventions');
  } finally {
    await ctx.fiber.dispose();
  }
});

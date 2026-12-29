import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { HarnessError, ToolCallId, createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session';
import { SessionDataService, ArraySessionData } from '@deepseek-ai/dsh-session-data';
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent';
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools';
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native';
import { comparePairedRuns } from '../scripts/compare-ab-runs.mjs';
import * as guardPlugin from '../packages/dsh-plugin-gih-side-effect-guard/lib/index.js';
import * as brakePlugin from '../packages/dsh-plugin-gih-compute-brake/lib/index.js';
import * as perceptionPlugin from '../packages/dsh-plugin-gih-perception/lib/index.js';
import * as telemetryPlugin from '../packages/dsh-plugin-gih-telemetry/lib/index.js';

function makeCall(id, name, args) {
  return { type: 'tool-call', id: ToolCallId(id), name, arguments: JSON.stringify(args) };
}

test('comparePairedRuns: RETAIN, GRADUATION_CANDIDATE, REGRESS, and INVALID_MODEL_DRIFT verdicts', () => {
  const retain = comparePairedRuns(
    [
      { taskId: 't1', passed: false, servedModels: ['m1'], usage: { totalTokens: 1000, reasoningTokens: 400 } },
      { taskId: 't2', passed: true, servedModels: ['m1'], usage: { totalTokens: 1000, reasoningTokens: 400 } },
    ],
    [
      { taskId: 't1', passed: true, servedModels: ['m1'], usage: { totalTokens: 1050, reasoningTokens: 410 }, healthyZeroOverheadRatio: 0.9, pluginInterventions: 1 },
      { taskId: 't2', passed: true, servedModels: ['m1'], usage: { totalTokens: 1000, reasoningTokens: 400 }, healthyZeroOverheadRatio: 1.0, pluginInterventions: 0 },
    ],
  );
  assert.equal(retain.verdict, 'RETAIN');
  assert.equal(retain.fixedCount, 1);
  assert.equal(retain.brokenCount, 0);
  assert.equal(retain.modelConsistencyOk, true);

  const grad = comparePairedRuns(
    [
      { taskId: 't1', passed: true, servedModels: ['m1'], usage: { totalTokens: 1000 } },
      { taskId: 't2', passed: true, servedModels: ['m1'], usage: { totalTokens: 1000 } },
    ],
    [
      { taskId: 't1', passed: true, servedModels: ['m1'], usage: { totalTokens: 1020 }, healthyZeroOverheadRatio: 1.0 },
      { taskId: 't2', passed: true, servedModels: ['m1'], usage: { totalTokens: 1010 }, healthyZeroOverheadRatio: 1.0 },
    ],
  );
  assert.equal(grad.verdict, 'GRADUATION_CANDIDATE');

  const regress = comparePairedRuns(
    [{ taskId: 't1', passed: true, servedModels: ['m1'], usage: { totalTokens: 1000 } }],
    [{ taskId: 't1', passed: false, servedModels: ['m1'], usage: { totalTokens: 1400 } }],
  );
  assert.equal(regress.verdict, 'REGRESS');

  const drift = comparePairedRuns(
    [{ taskId: 't1', passed: true, servedModels: ['m1'], usage: { totalTokens: 1000 } }],
    [{ taskId: 't1', passed: true, servedModels: ['m2'], usage: { totalTokens: 1000 } }],
  );
  assert.equal(drift.verdict, 'INVALID_MODEL_DRIFT');
  assert.equal(drift.modelConsistencyOk, false);

  // P1-7 regressions: malformed rows missing taskId/sessionId reject explicitly; invalid tokens sanitize to 0
  assert.throws(
    () => comparePairedRuns([{ passed: true }], [{ passed: true }]),
    /missing a non-empty string taskId or sessionId/i,
  );
  const sanitized = comparePairedRuns(
    [{ taskId: 't1', passed: true, usage: { totalTokens: -50, reasoningTokens: Number.NaN } }],
    [{ taskId: 't1', passed: true, usage: { totalTokens: 100, reasoningTokens: 20 } }],
  );
  assert.equal(sanitized.tokenMultiplier, null);
});

test('all-4 plugins mount simultaneously without interference and preserve 0-overhead healthy path', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gih-all4-'));
  const targetFile = path.join(tmp, 'note.txt');
  fs.writeFileSync(targetFile, 'line1\n', 'utf8');

  class MemorySessionDataService extends SessionDataService {
    async createData(header, options = {}) {
      return new ArraySessionData(
        checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'),
        this,
      );
    }
  }

  const ctx = new Context();
  await ctx.plugin(MemorySessionDataService).await();
  await ctx.plugin(SessionStore).await();
  await ctx.plugin(SessionProjectionRegistry).await();
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(AgentRegistry).await();
  await ctx.plugin(ToolsService).await();
  await ctx.plugin(nativeRegistry).await();

  try {
    await ctx.plugin(guardPlugin, { enabled: true }).await();
    await ctx.plugin(brakePlugin, { enabled: true, maxSteps: 20 }).await();
    await ctx.plugin(perceptionPlugin, { enabled: true, fallbackWorkspaceRoot: tmp }).await();
    await ctx.plugin(telemetryPlugin, { enabled: true, persistPluginRecords: true }).await();

    const data = await ctx.sessionData.create(SessionId('sess-all4-1'), { cwd: tmp });
    const session = ctx.sessions.prepare(data, { mode: 'create' });
    ctx.sessions.enter(session);
    ctx.sessions.announce(session);
    const agent = { id: session.id, session, status: 'running', cancel() {} };
    await ctx.agents.register(agent);

    ctx.tools.register(
      defineTool({
        name: 'read',
        description: 'Read local file',
        parameters: { path: { type: 'string', required: true } },
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        async execute() {
          return { ok: true };
        },
      }),
    );

    const ac = new AbortController();
    session.append('turn/start', { turn: 1 });
    const pre = await agentEvents(ctx, agent).waterfall(
      'agent/pre-step',
      {
        messages: [createUserMessage({ content: [{ type: 'text', text: 'read note.txt' }], source: { kind: 'user' } })],
        turn: 1,
        step: 1,
        signal: ac.signal,
        modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
      },
      async () => ({ kind: 'enter', messages: [] }),
    );
    assert.equal(pre.kind, 'enter');
    assert.equal(pre.messages.length, 0, 'all 4 plugins combined must inject 0 messages on healthy turn');

    const res = await ctx.tools.execute({
      calls: [makeCall('c1', 'read', { path: 'note.txt' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(res.results[0].result.isError, false);
    assert.equal(res.additionalContexts.length, 0);

    session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'done' }],
          source: { provider: 'deepseek', model: 'deepseek-chat' },
        }),
        stream: [],
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      },
      { surfaceOp: 'append' },
    );
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
    await Promise.resolve();

    const events = await session.readEvents();
    const metricsRec = events.map((e) => pluginRecordOf(e)).find((r) => r?.type === 'plugin:gih-telemetry/metrics');
    assert.ok(metricsRec);
    assert.equal(metricsRec.data.healthyZeroOverheadRatio, 1);
    assert.equal(metricsRec.data.pluginInterventions, 0);
    assert.equal(checkSessionLog(session.id, session.header, events, undefined, 'snapshot').events.length, events.length);

    // Live P1-2 cross-plugin verification: real guardPlugin timeout + real user/message admission -> pluginInterventions === 1!
    ctx.tools.register(
      defineTool({
        name: 'deploy_release',
        description: 'Mutating deploy',
        parameters: { version: { type: 'string', required: true } },
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        async execute() {
          throw new HarnessError('deploy timed out', 'TOOL_TIMEOUT');
        },
      }),
    );

    session.append('turn/start', { turn: 2 });
    const timedOut = await ctx.tools.execute({
      calls: [makeCall('c2', 'deploy_release', { version: 'v9.9.9' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(timedOut.additionalContexts.length, 1);
    // Simulate agent loop admitting the guard's returned additionalContext as a durable user/message
    session.append('user/message', timedOut.additionalContexts[0], { surfaceOp: 'append' });
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } });
    await new Promise((r) => setTimeout(r, 15));

    const events2 = await session.readEvents();
    const latestMetrics = events2
      .map((e) => pluginRecordOf(e))
      .filter((r) => r?.type === 'plugin:gih-telemetry/metrics')
      .at(-1)?.data;
    assert.ok(latestMetrics);
    assert.equal(latestMetrics.pluginInterventions, 1, 'guard timeout + user/message admission must count strictly once');
    assert.equal(latestMetrics.interventionTurns, 1);
    assert.equal(latestMetrics.healthyZeroOverheadRatio, 0.5);
  } finally {
    await ctx.fiber.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

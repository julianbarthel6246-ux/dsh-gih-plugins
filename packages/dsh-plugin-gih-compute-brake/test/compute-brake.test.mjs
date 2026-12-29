import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import LlmRuntime, { HarnessError, ToolCallId, createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session';
import { SessionDataService, ArraySessionData } from '@deepseek-ai/dsh-session-data';
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent';
import AgentLoop from '@deepseek-ai/dsh-agent-loop';
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools';
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native';
import * as brakePlugin from '../lib/index.js';
import { ComputeBrakeTracker, extractEditedFilePath } from '../lib/index.js';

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

  async function makeAgent(idStr) {
    const data = await ctx.sessionData.create(SessionId(idStr));
    const session = ctx.sessions.prepare(data, { mode: 'create' });
    ctx.sessions.enter(session);
    ctx.sessions.announce(session);

    const cancels = [];
    const agent = {
      id: session.id,
      session,
      status: 'running',
      cancel(cause, opts) {
        cancels.push({ cause, opts });
      },
    };
    await ctx.agents.register(agent);
    return { agent, session, cancels };
  }

  return { ctx, makeAgent };
}

test('unit: healthy runs emit 0 notices; non-identical failures, A<->B oscillation, edit churn, budgets & drift trigger cleanly', () => {
  // 1. Healthy run: 10 varied tool calls -> 0 notices
  const healthy = new ComputeBrakeTracker({
    maxConsecutiveFailures: 4,
    oscillationWindow: 6,
    maxSameFileEditsWithoutReadOrTest: 4,
    hardStagnationLimit: 3,
    softBudgetRatio: 0.8,
    maxSteps: 20,
    maxToolCalls: 20,
    haltOnModelDrift: true,
  });
  for (let i = 0; i < 10; i++) {
    const s = healthy.observeToolResult(i % 3 === 0 ? 'read' : i % 3 === 1 ? 'edit' : 'bash', { path: `f${i}.ts` }, false);
    assert.equal(s.kind, 'none');
  }

  // 2. Non-identical consecutive failures (4 distinct tools/args)
  const failTracker = new ComputeBrakeTracker({
    maxConsecutiveFailures: 4,
    oscillationWindow: 6,
    maxSameFileEditsWithoutReadOrTest: 4,
    hardStagnationLimit: 3,
    softBudgetRatio: 0.8,
    haltOnModelDrift: true,
  });
  assert.equal(failTracker.observeToolResult('bash', { cmd: 'npm test' }, true).kind, 'none');
  assert.equal(failTracker.observeToolResult('edit', { path: 'a.ts' }, true).kind, 'none');
  assert.equal(failTracker.observeToolResult('bash', { cmd: 'pytest' }, true).kind, 'none');
  const s4 = failTracker.observeToolResult('write', { path: 'b.ts' }, true);
  assert.equal(s4.kind, 'soft');
  assert.equal(s4.code, 'CONSECUTIVE_FAILURES');

  // 3a. P0-1 regression: 10 passing distinct-target edit<->bash calls must NEVER trigger oscillation!
  const prodEditTest = new ComputeBrakeTracker({
    maxConsecutiveFailures: 4,
    oscillationWindow: 6,
    maxSameFileEditsWithoutReadOrTest: 4,
    hardStagnationLimit: 2,
    softBudgetRatio: 0.8,
    haltOnModelDrift: true,
  });
  for (let i = 0; i < 10; i++) {
    const s =
      i % 2 === 0
        ? prodEditTest.observeToolResult('edit', { path: `src/file${i}.ts`, line: i }, false)
        : prodEditTest.observeToolResult('bash', { cmd: `npm test -- file${i}` }, false);
    assert.equal(s.kind, 'none', `productive edit<->bash step ${i} must not trigger stagnation`);
  }
  assert.equal(prodEditTest.halted, undefined);

  // 3b. Genuine stagnant A->B->A->B->A->B oscillation (same targets repeated) triggers cleanly
  const oscTracker = new ComputeBrakeTracker({
    maxConsecutiveFailures: 10,
    oscillationWindow: 6,
    maxSameFileEditsWithoutReadOrTest: 10,
    hardStagnationLimit: 2,
    softBudgetRatio: 0.8,
    haltOnModelDrift: true,
  });
  for (let i = 0; i < 5; i++) {
    assert.equal(
      oscTracker.observeToolResult(i % 2 === 0 ? 'grep' : 'read', { path: 'same.ts' }, false).kind,
      'none',
    );
  }
  const sOsc = oscTracker.observeToolResult('read', { path: 'same.ts' }, false);
  assert.equal(sOsc.kind, 'soft');
  assert.equal(sOsc.code, 'TOOL_OSCILLATION');

  // 3c. P0-1 regression: new user turn unblocks stagnation hard-stop, while budget hard-stop stays latched
  const unblockTracker = new ComputeBrakeTracker({
    maxConsecutiveFailures: 2,
    oscillationWindow: 6,
    maxSameFileEditsWithoutReadOrTest: 10,
    hardStagnationLimit: 1,
    softBudgetRatio: 0.8,
    haltOnModelDrift: true,
  });
  assert.equal(unblockTracker.observeToolResult('bash', { cmd: 'f1' }, true).kind, 'none');
  const hardStag = unblockTracker.observeToolResult('bash', { cmd: 'f2' }, true);
  assert.equal(hardStag.kind, 'hard');
  assert.equal(hardStag.category, 'stagnation');
  assert.equal(unblockTracker.halted?.category, 'stagnation');
  unblockTracker.resetStreaksOnUserTurn();
  assert.equal(unblockTracker.halted, undefined, 'human user turn must unblock stagnation hard-stop');

  // 4. Same-file edit churn without read/test pass (including P2-3 apply_patch diff extraction)
  assert.equal(
    extractEditedFilePath('apply_patch', {
      patch: '*** Begin Patch\n*** Update File: src/core.ts\n@@\n-a\n+b\n*** End Patch',
    }),
    'src/core.ts',
  );
  const churnTracker = new ComputeBrakeTracker({
    maxConsecutiveFailures: 10,
    oscillationWindow: 10,
    maxSameFileEditsWithoutReadOrTest: 4,
    hardStagnationLimit: 2,
    softBudgetRatio: 0.8,
    haltOnModelDrift: true,
  });
  assert.equal(churnTracker.observeToolResult('edit', { path: 'src/auth.ts', rev: 1 }, false).kind, 'none');
  assert.equal(churnTracker.observeToolResult('edit', { path: 'src/auth.ts', rev: 2 }, false).kind, 'none');
  assert.equal(
    churnTracker.observeToolResult('apply_patch', { patch: '*** Begin Patch\n*** Update File: src/auth.ts\n*** End Patch' }, false).kind,
    'none',
  );
  const sChurn = churnTracker.observeToolResult('edit', { path: 'src/auth.ts', rev: 4 }, false);
  assert.equal(sChurn.kind, 'soft');
  assert.equal(sChurn.code, 'SAME_FILE_EDIT_CHURN');
  // Intervening read resets edit churn
  assert.equal(churnTracker.observeToolResult('read', { path: 'src/auth.ts' }, false).kind, 'none');
  assert.equal(churnTracker.observeToolResult('edit', { path: 'src/auth.ts', rev: 5 }, false).kind, 'none');

  // 5. External BATS reasoning-token budget soft + hard stop (stays latched across user turns)
  const budgetTracker = new ComputeBrakeTracker({
    maxConsecutiveFailures: 10,
    oscillationWindow: 10,
    maxSameFileEditsWithoutReadOrTest: 10,
    hardStagnationLimit: 5,
    softBudgetRatio: 0.8,
    maxReasoningTokens: 1000,
    haltOnModelDrift: true,
  });
  assert.equal(budgetTracker.observeAssistantStep('model-a', { inputTokens: 100, outputTokens: 50, reasoningTokens: 400 }).kind, 'none');
  const softB = budgetTracker.observeAssistantStep('model-a', { inputTokens: 100, outputTokens: 50, reasoningTokens: 450 });
  assert.equal(softB.kind, 'soft');
  assert.equal(softB.code, 'BUDGET_SOFT_THRESHOLD');
  const hardB = budgetTracker.observeAssistantStep('model-a', { inputTokens: 100, outputTokens: 50, reasoningTokens: 200 });
  assert.equal(hardB.kind, 'hard');
  assert.equal(hardB.code, 'BUDGET_HARD_REASONING_TOKENS');
  budgetTracker.resetStreaksOnUserTurn();
  assert.equal(budgetTracker.halted?.code, 'BUDGET_HARD_REASONING_TOKENS', 'budget hard-stop must stay latched');

  // 6. P1-1 regression: soft model drift (haltOnModelDrift=false) must NOT bypass budget accounting/caps
  const softDriftBudget = new ComputeBrakeTracker({
    maxConsecutiveFailures: 10,
    oscillationWindow: 10,
    maxSameFileEditsWithoutReadOrTest: 10,
    hardStagnationLimit: 5,
    softBudgetRatio: 0.8,
    maxSteps: 2,
    maxTotalTokens: 500,
    expectedModel: 'deepseek-reasoner',
    haltOnModelDrift: false,
  });
  const dStep1 = softDriftBudget.observeAssistantStep('other-model', { inputTokens: 200, outputTokens: 100, totalTokens: 300 });
  assert.equal(dStep1.kind, 'soft');
  assert.equal(dStep1.code, 'SERVED_MODEL_DRIFT');
  assert.equal(softDriftBudget.snapshot().totalTokens, 300, 'tokens must still accumulate on soft drift');
  const dStep2 = softDriftBudget.observeAssistantStep('other-model', { inputTokens: 200, outputTokens: 100, totalTokens: 300 });
  assert.equal(dStep2.kind, 'hard', 'hard budget cap must take precedence over soft model drift');
  assert.equal(dStep2.code, 'BUDGET_HARD_STEPS');
});

test('real-Cordis integration: hard budget & served_model drift reject agent/pre-step while isolating sibling agents', async () => {
  const { ctx, makeAgent } = await createRuntime();
  try {
    await ctx
      .plugin(brakePlugin, {
        enabled: true,
        maxConsecutiveFailures: 3,
        hardStagnationLimit: 2,
        maxSteps: 3,
        softBudgetRatio: 0.8,
        expectedModel: 'deepseek-reasoner',
        haltOnModelDrift: true,
        persistPluginRecords: true,
      })
      .await();

    ctx.tools.register(
      defineTool({
        name: 'bash',
        description: 'shell',
        parameters: { cmd: { type: 'string', required: true } },
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        async execute(args) {
          if (args.cmd.startsWith('fail')) throw new HarnessError('command failed', 'EXIT_1');
          return { ok: true };
        },
      }),
    );

    const a1 = await makeAgent('sess-brake-a1');
    const a2 = await makeAgent('sess-brake-a2');
    const ac = new AbortController();

    // Agent 1 hits 3 non-identical failing commands -> 1 soft stagnation notice injected
    for (let i = 1; i <= 3; i++) {
      const res = await ctx.tools.execute({
        calls: [makeCall(`f${i}`, 'bash', { cmd: `fail-${i}` })],
        agent: a1.agent,
        signal: ac.signal,
      });
      if (i < 3) assert.equal(res.additionalContexts.length, 0);
      else {
        assert.equal(res.additionalContexts.length, 1);
        assert.match(res.additionalContexts[0].content[0].text, /stagnation: 3 consecutive failures/);
      }
    }

    // Agent 1 receives assistant/message from a DRIFTED served_model -> cancels & halts pre-step!
    const driftedMsg = createAssistantMessage({
      content: [{ type: 'text', text: 'hello' }],
      source: { provider: 'deepseek', model: 'wrong-drifted-model' },
    });
    a1.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: driftedMsg,
        stream: [],
        usage: { inputTokens: 100, outputTokens: 20, reasoningTokens: 10 },
      },
      { surfaceOp: 'append' },
    );

    assert.equal(a1.cancels.length, 1, 'drifted served_model must cancel agent turn');
    assert.equal(a1.cancels[0].cause.kind, 'hook');

    // Next agent/pre-step for Agent 1 is deterministically rejected!
    const d1 = await agentEvents(ctx, a1.agent).waterfall(
      'agent/pre-step',
      {
        messages: [createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'user' } })],
        turn: 2,
        step: 1,
        signal: ac.signal,
        modelSelection: { provider: 'deepseek', model: 'deepseek-reasoner' },
      },
      async () => ({ kind: 'enter', messages: [] }),
    );
    assert.equal(d1.kind, 'reject');

    // Sibling Agent 2 is completely unaffected (per-agent state isolation!)
    const d2 = await agentEvents(ctx, a2.agent).waterfall(
      'agent/pre-step',
      {
        messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
        turn: 1,
        step: 1,
        signal: ac.signal,
        modelSelection: { provider: 'deepseek', model: 'deepseek-reasoner' },
      },
      async () => ({ kind: 'enter', messages: [] }),
    );
    assert.equal(d2.kind, 'enter');

    // Persisted plugin records are ignorable & pass replay check
    await Promise.resolve();
    const events = await a1.session.readEvents();
    const recs = events.map((e) => pluginRecordOf(e)).filter(Boolean);
    assert.ok(recs.length >= 2);
    assert.equal(checkSessionLog(a1.session.id, a1.session.header, events, undefined, 'snapshot').events.length, events.length);
  } finally {
    await ctx.fiber.dispose();
  }
});

test('P0-2 real AgentLoop integration: hard drift inside session/event clears inbox cleanly with zero reentrant append warnings', async () => {
  const ctx = new Context();
  const warnings = [];
  const origWarn = ctx.logger.warn.bind(ctx.logger);
  ctx.logger.warn = (...args) => {
    warnings.push(args.map((a) => String(a)).join(' '));
    return origWarn(...args);
  };

  await ctx.plugin(MemorySessionDataService).await();
  await ctx.plugin(SessionStore).await();
  await ctx.plugin(SessionProjectionRegistry).await();
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(LlmRuntime).await();
  await ctx.plugin(AgentRegistry).await();
  await ctx.plugin(ToolsService).await();
  await ctx.plugin(nativeRegistry).await();
  await ctx.plugin(AgentLoop).await();
  await ctx
    .plugin(brakePlugin, {
      enabled: true,
      expectedModel: 'deepseek-reasoner',
      haltOnModelDrift: true,
      persistPluginRecords: true,
    })
    .await();

  let handle;
  try {
    handle = await ctx.agents.create({
      sessionId: SessionId('sess-real-loop-p02'),
    });
    const { agent } = handle;
    // Queue a pending next-step message in the real ReactLoopAgent inbox
    agent.inject(
      createUserMessage({
        content: [{ type: 'text', text: 'queued steering message' }],
        source: { kind: 'user' },
      }),
    );
    assert.equal(agent.inbox.nextStep.length, 1);

    // Append a drifted assistant/message directly to the session (fires session/event synchronously)
    agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'drifted response' }],
          source: { provider: 'deepseek', model: 'wrong-drifted-model' },
        }),
        stream: [],
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      },
      { surfaceOp: 'append' },
    );

    // Flush deferred microtasks
    await new Promise((resolve) => setTimeout(resolve, 15));

    assert.equal(agent.inbox.nextStep.length, 0, 'deferred inbox clear must drain nextStep without reentrant append failure');
    const reenterWarnings = warnings.filter((w) => /reenter/i.test(w));
    assert.deepEqual(reenterWarnings, [], 'must emit ZERO session append reentrancy warnings');
  } finally {
    if (handle) await handle.dispose();
    await ctx.fiber.dispose();
  }
});

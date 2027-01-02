import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import * as gih from '../../src/index.js';
import {
  JUDGMENT_INDEPENDENCE_PRINCIPLE,
  AUTONOMOUS_JUDGMENT_SUFFIX,
  resolveMode,
} from '../../src/work-mode.js';
import { CapabilityAwareness } from '../../src/capability-awareness.js';
import { CapabilityRegistry } from '../../src/capability-registry.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import { DshCollaborationBridge } from '../../src/dsh-collaboration.js';

async function bootModeHarness(pluginConfig, scripted) {
  const ctx = new Context();
  await mountAgentLoopTestDependencies(ctx, {});
  ctx.provide('workingDirectory', {
    get: () => process.cwd(),
    ensure: async () => process.cwd(),
    set: async () => process.cwd(),
  });
  if (!ctx.get('systemPrompt')) await ctx.plugin(SystemPrompt);
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(gih, pluginConfig);

  const capturedRequests = [];
  class CaptureAdapter extends LlmAdapter {
    async *stream(opts) {
      capturedRequests.push({
        messages: structuredClone(opts.messages ?? []),
        tools: (opts.tools ?? []).map((t) => ({ name: t.name, description: t.description })),
      });
      const reply = scripted ? await scripted(opts, capturedRequests.length) : null;
      const blocks = reply?.message?.content ?? [{ type: 'text', text: 'DIRECT_OK' }];
      for (let i = 0; i < blocks.length; i++) {
        yield { type: 'block-start', index: i, blockType: blocks[i].type ?? 'text' };
        yield { type: 'block-end', index: i, block: blocks[i] };
      }
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['v32-mode'], new CaptureAdapter());

  const harness = await mountAgentLoopTestHarness(ctx);
  const agent = await harness.create('v32-mode-agent', { provider: 'v32-mode', model: 'scripted-mode' });
  agent.model.select({ provider: 'v32-mode', model: 'scripted-mode' });
  const runTurn = async (text) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }));
    await agent.whenIdle();
  };
  const cleanup = async () => {
    await ctx.fiber.dispose();
  };
  return { ctx, agent, runTurn, capturedRequests, cleanup };
}

function getAllMessageText(messages) {
  return (messages ?? [])
    .flatMap((m) =>
      Array.isArray(m.content)
        ? m.content.map((c) => (typeof c?.text === 'string' ? c.text : ''))
        : typeof m?.content === 'string'
          ? [m.content]
          : []
    )
    .join('\n');
}

function countReminders(messages) {
  return (messages ?? []).filter((m) => m?.source?.kind === 'gih-dsh').length;
}

test('V32-B02-1: All modes (off/autonomous/assisted/guided/dual) & explicit disable expose exact tool counts, single-source principle, and zero duplicate stacking', async () => {
  // Exact byte-count invariants
  assert.equal(Buffer.byteLength(JUDGMENT_INDEPENDENCE_PRINCIPLE, 'utf8'), 240);
  assert.equal(Buffer.byteLength(AUTONOMOUS_JUDGMENT_SUFFIX, 'utf8'), 69);

  // 1. off -> 0 tools, 0 reminders, 0 principle
  {
    const h = await bootModeHarness({ bootstrapMode: 'off' });
    try {
      await h.runTurn('你好');
      const req = h.capturedRequests[0];
      const gihTools = req.tools.filter((t) => t.name.startsWith('cap_') || t.name.startsWith('org_') || t.name.startsWith('ctx_') || t.name.startsWith('exp_'));
      assert.equal(gihTools.length, 0);
      assert.equal(countReminders(req.messages), 0);
      assert.equal(getAllMessageText(req.messages).includes(JUDGMENT_INDEPENDENCE_PRINCIPLE), false);
    } finally {
      await h.cleanup();
    }
  }

  // 2. autonomous -> 1 tool (cap_discover with suffix), 0 startup reminders, direct answer with 0 tool calls
  {
    const h = await bootModeHarness({ workMode: 'autonomous' });
    try {
      await h.runTurn('把 Hello 翻译成中文');
      const req = h.capturedRequests[0];
      const gihTools = req.tools.filter((t) => t.name.startsWith('cap_') || t.name.startsWith('org_') || t.name.startsWith('ctx_') || t.name.startsWith('exp_'));
      assert.equal(gihTools.length, 1);
      assert.equal(gihTools[0].name, 'cap_discover');
      assert.ok(gihTools[0].description.endsWith(AUTONOMOUS_JUDGMENT_SUFFIX));
      assert.equal(countReminders(req.messages), 1);
      const autoNote = req.messages.find((m) => m.source?.kind === 'gih-dsh')?.content?.[0]?.text ?? '';
      assert.ok(Buffer.byteLength(autoNote, 'utf8') <= 420);
      assert.equal(getAllMessageText(req.messages).includes(JUDGMENT_INDEPENDENCE_PRINCIPLE), false);
    } finally {
      await h.cleanup();
    }
  }

  // 3. autonomous + explicit disable (injectL0Overview: false) -> suffix NOT injected
  {
    const h = await bootModeHarness({ workMode: 'autonomous', injectL0Overview: false });
    try {
      await h.runTurn('你好');
      const req = h.capturedRequests[0];
      const discover = req.tools.find((t) => t.name === 'cap_discover');
      assert.ok(discover);
      assert.equal(discover.description.includes(AUTONOMOUS_JUDGMENT_SUFFIX), false);
      assert.equal(countReminders(req.messages), 0);
    } finally {
      await h.cleanup();
    }
  }

  // 4. assisted (3 tools) & guided (9 tools) & legacy dual (2 tools): 1 startup reminder merged with principle, no re-injection on turn 2
  for (const [label, cfg, expectedCount] of [
    ['assisted', { workMode: 'assisted' }, 3],
    ['guided', { workMode: 'guided' }, 9],
    ['dual', { bootstrapMode: 'dual' }, 2],
  ]) {
    const h = await bootModeHarness(cfg);
    try {
      await h.runTurn('第一轮直接问答');
      const req1 = h.capturedRequests[0];
      const gihTools = req1.tools.filter((t) => t.name.startsWith('cap_') || t.name.startsWith('org_') || t.name.startsWith('ctx_') || t.name.startsWith('exp_'));
      assert.equal(gihTools.length, expectedCount, `${label}: expected ${expectedCount} tools`);
      const text1 = getAllMessageText(req1.messages);
      const matches1 = text1.split(JUDGMENT_INDEPENDENCE_PRINCIPLE).length - 1;
      assert.equal(matches1, 1, `${label}: principle must appear exactly once in turn 1`);

      await h.runTurn('第二轮续聊');
      const req2 = h.capturedRequests[1];
      const text2 = getAllMessageText(req2.messages);
      const matches2 = text2.split(JUDGMENT_INDEPENDENCE_PRINCIPLE).length - 1;
      assert.ok(matches2 <= 1, `${label}: principle must NOT be re-injected on turn 2 (got ${matches2})`);
    } finally {
      await h.cleanup();
    }
  }

  // 5. Explicit disable in guided mode (enableProactiveHints: false) -> 0 principle injection
  {
    const h = await bootModeHarness({ workMode: 'guided', enableProactiveHints: false });
    try {
      await h.runTurn('测试禁用');
      const req = h.capturedRequests[0];
      assert.equal(getAllMessageText(req.messages).includes(JUDGMENT_INDEPENDENCE_PRINCIPLE), false);
    } finally {
      await h.cleanup();
    }
  }

  // 6. Deduplication: if prompt already contains JUDGMENT_INDEPENDENCE_PRINCIPLE (e.g. child brief), pre-step does NOT stack a second copy
  {
    const h = await bootModeHarness({ workMode: 'guided' });
    try {
      await h.runTurn(`子任务说明：${JUDGMENT_INDEPENDENCE_PRINCIPLE}`);
      const req = h.capturedRequests[0];
      const text = getAllMessageText(req.messages);
      const count = text.split(JUDGMENT_INDEPENDENCE_PRINCIPLE).length - 1;
      assert.equal(count, 1, `Must not stack duplicate principle when already present in context (got ${count})`);
    } finally {
      await h.cleanup();
    }
  }

  // 7. CapabilityAwareness.suggestForContext explicitHelp does NOT leak into autonomous/off
  {
    const reg = new CapabilityRegistry();
    const aw = new CapabilityAwareness(reg, { enableProactiveHints: true });
    assert.equal(aw.suggestForContext('help', { explicitHelp: true, workMode: 'autonomous' }), null);
    assert.equal(aw.suggestForContext('help', { explicitHelp: true, workMode: 'off' }), null);
    const assistedHelp = aw.suggestForContext('help', { explicitHelp: true, workMode: 'assisted' });
    assert.ok(assistedHelp?.note.includes(JUDGMENT_INDEPENDENCE_PRINCIPLE));
  }
});

test('V32-B03: Autonomous model discovers org_manage via cap_discover(openManager=true), sketches & prepares review, then opts out via close_review with 0 spawned agents', async () => {
  let capturedReviewId = null;
  let capturedAgentsStarted = 0;

  const h = await bootModeHarness({ workMode: 'autonomous' }, async (opts, turn) => {
    // Capture tool result from prepare_review on turn 4 so turn 5 can close it
    if (turn === 5) {
      for (const msg of opts.messages ?? []) {
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        for (const b of blocks) {
          const raw = typeof b?.text === 'string' ? b.text : typeof b?.content === 'string' ? b.content : '';
          if (raw.includes('"reviewId"')) {
            try {
              const parsed = JSON.parse(raw);
              if (parsed?.reviewId) {
                capturedReviewId = parsed.reviewId;
                capturedAgentsStarted += parsed.agentsStarted ?? 0;
              }
            } catch {}
          }
        }
      }
    }

    if (turn === 1) {
      return {
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              id: 'discover-open',
              name: 'cap_discover',
              arguments: JSON.stringify({ query: 'review', openManager: true }),
            },
          ],
        },
      };
    }
    if (turn === 2) {
      return {
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              id: 'describe-org',
              name: 'org_manage',
              arguments: JSON.stringify({ action: 'describe_action', params: { category: 'review' } }),
            },
          ],
        },
      };
    }
    if (turn === 3) {
      return {
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              id: 'sketch-optout',
              name: 'org_manage',
              arguments: JSON.stringify({
                action: 'sketch_org',
                params: {
                  plan: {
                    schemaVersion: 2,
                    planId: 'b03-optout-plan',
                    goal: { objective: '简单配置核对' },
                    roles: [{ id: 'lead', duty: '单人核对', binding: 'self' }],
                    relations: [],
                    tasks: [{ id: 't1', owner: 'lead', output: '结论', dependsOn: [] }],
                  },
                },
              }),
            },
          ],
        },
      };
    }
    if (turn === 4) {
      return {
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              id: 'prep-rev-optout',
              name: 'org_manage',
              arguments: JSON.stringify({
                action: 'prepare_review',
                params: {
                  target: { kind: 'plan', planId: 'b03-optout-plan', revision: 1 },
                  focus: '确认是否真需要拆分复核',
                },
              }),
            },
          ],
        },
      };
    }
    if (turn === 5 && capturedReviewId) {
      return {
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              id: 'close-rev-optout',
              name: 'org_manage',
              arguments: JSON.stringify({
                action: 'close_review',
                params: { reviewId: capturedReviewId, reason: '任务足够简单，决定不拆分、不启动子代理' },
              }),
            },
          ],
        },
      };
    }
    return {
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '已审视并关闭评议，任务简单，直接单人完成，未启动任何子代理。' }],
      },
    };
  });

  try {
    await h.runTurn('请先按需发现组织与评议能力，如果太简单就直接关闭评议并单人回答。');
    assert.equal(h.capturedRequests.length, 6);
    // Step 1: only cap_discover (ToolStep frozen)
    const step1Gih = h.capturedRequests[0].tools.filter((t) => t.name === 'cap_discover' || t.name === 'org_manage');
    assert.deepEqual(step1Gih.map((t) => t.name), ['cap_discover']);
    // Step 2: org_manage becomes visible on next step
    const step2Names = h.capturedRequests[1].tools.map((t) => t.name);
    assert.ok(step2Names.includes('org_manage'), 'Expected org_manage to open on step 2 after openManager=true');
    assert.ok(capturedReviewId, 'Expected prepare_review to create a reviewId before opt-out');
    assert.equal(capturedAgentsStarted, 0, 'Opt-out path must start 0 agents');
  } finally {
    await h.cleanup();
  }
});

test('V32-J01: No answer rewriting, no stance classifier, softened readOnly prose regex vs explicit readOnlyRequired, and non-stacking brief', () => {
  // 1. resolveMode has zero stance/sycophancy classifiers
  const m = resolveMode({ workMode: 'guided' });
  assert.equal(m.promptPolicy.judgmentPrinciple, JUDGMENT_INDEPENDENCE_PRINCIPLE);

  // 2. prepareAssignment: prose-only read-only constraint -> advisoryHints only (not unenforceableConstraints)
  const pm = new OrganizationPlanManager();
  const bridge = new DshCollaborationBridge();
  const planRes = pm.sketchPlan({
    schemaVersion: 2,
    goal: { objective: '核对三行订单总额', constraints: ['尽量只读核对，不修改原文件'], acceptance: ['总额核对一致'] },
    roles: [{ id: 'checker', duty: '核对订单', binding: 'self' }],
    tasks: [{ id: 't1', owner: 'checker', output: '核对结果' }],
  });
  assert.equal(planRes.ok, true);

  const proseOnly = bridge.prepareAssignment({
    plan: planRes.plan,
    taskId: 't1',
    readOnlyRequired: false,
  });
  assert.equal(proseOnly.ok, true);
  assert.equal(
    proseOnly.unenforceableConstraints.some((c) => c.constraint === 'read_only_enforcement'),
    false,
    'Prose-only regex must not silently elevate to hard unenforceableConstraints'
  );
  assert.equal(
    proseOnly.advisoryHints.some((h) => h.hint === 'read_only_prose_detected' && h.advisoryOnly === true),
    true
  );
  assert.equal(proseOnly.brief.judgmentPrinciple, JUDGMENT_INDEPENDENCE_PRINCIPLE);

  // Explicit readOnlyRequired=true -> unenforceableConstraints
  const explicitRo = bridge.prepareAssignment({
    plan: planRes.plan,
    taskId: 't1',
    readOnlyRequired: true,
    channelAlreadyHasPrinciple: true,
  });
  assert.equal(explicitRo.ok, true);
  assert.equal(
    explicitRo.unenforceableConstraints.some((c) => c.constraint === 'read_only_enforcement'),
    true
  );
  assert.equal(
    explicitRo.brief.judgmentPrinciple,
    undefined,
    'Must not stack judgmentPrinciple in brief when channelAlreadyHasPrinciple=true'
  );
});

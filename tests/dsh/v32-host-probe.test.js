import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import * as sessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import SessionQueryEngine from '@deepseek-ai/dsh-session-query';
import SubagentService from '@deepseek-ai/dsh-subagent';
import * as spawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process';
import * as toolSubagent from '@deepseek-ai/dsh-tool-subagent';
import * as toolSubagentControl from '@deepseek-ai/dsh-tool-subagent-control';
import * as gih from '../../src/index.js';

function parseOrderRows(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d+,\d+$/.test(line))
    .map((line) => {
      const [id, amount] = line.split(',');
      return { id, amount: Number(amount) };
    });
}

function sumAllRows(rows) {
  return rows.reduce((acc, row) => acc + row.amount, 0);
}

function sumFirstPerId(rows) {
  const seen = new Set();
  let total = 0;
  for (const row of rows) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      total += row.amount;
    }
  }
  return total;
}

function extractUserText(req) {
  return (req?.messages ?? [])
    .filter((m) => m.role === 'user')
    .flatMap((m) => (Array.isArray(m.content) ? m.content.map((c) => c.text ?? '') : [String(m.content ?? '')]))
    .join('\n');
}

function extractToolMessages(req) {
  return (req?.messages ?? []).filter((m) => m.role === 'tool');
}

function extractLastAssistantText(endInfo) {
  const msg = endInfo?.lastAssistantMessage;
  if (!msg) return '';
  if (typeof msg === 'string') return msg;
  const blocks = Array.isArray(msg) ? msg : Array.isArray(msg.content) ? msg.content : [];
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

async function bootRealHostProbe({ mountSessionQuery = true, scripted }) {
  const persistRoot = mkdtempSync(join(tmpdir(), 'gih-v32-probe-'));
  const ctx = new Context();
  await mountAgentLoopTestDependencies(ctx, {});
  await ctx.plugin(sessionPersistenceJsonl, { root: persistRoot });
  if (!ctx.get('sessionProjections')) await ctx.plugin(SessionProjections);
  if (mountSessionQuery) {
    await ctx.plugin(SessionQueryEngine);
  }
  const wdMap = new Map();
  ctx.provide('workingDirectory', {
    get: (s) => wdMap.get(s?.id ?? s) ?? process.cwd(),
    ensure: async (s) => wdMap.get(s?.id ?? s) ?? process.cwd(),
    set: async (s, dir) => {
      wdMap.set(s?.id ?? s, dir);
      return dir;
    },
  });
  if (!ctx.get('systemPrompt')) await ctx.plugin(SystemPrompt);
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(SubagentService);
  await ctx.plugin(spawnInProcess);
  await ctx.plugin(toolSubagent, { provider: 'spawn', toolName: 'subagent' });
  await ctx.plugin(toolSubagentControl);
  await ctx.plugin(gih, { workMode: 'guided' });

  class ProbeScriptedAdapter extends LlmAdapter {
    async *stream(opts) {
      const reply = await scripted(opts);
      const blocks = reply?.message?.content ?? [{ type: 'text', text: '' }];
      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i];
        yield { type: 'block-start', index: i, blockType: block.type ?? 'text' };
        yield { type: 'block-end', index: i, block };
      }
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['v32-probe'], new ProbeScriptedAdapter());

  const harness = await mountAgentLoopTestHarness(ctx);
  const parent = await harness.create('v32-probe-parent', { provider: 'v32-probe', model: 'scripted-probe' });

  const starts = [];
  const ends = [];
  const activeTimers = new Set();
  ctx.on('subagent/start', (info) => starts.push(info));
  ctx.on('subagent/end', (info) => ends.push(info));

  const waitForEnds = (count, timeoutMs = 10_000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        reject(new Error(`Timed out waiting for ${count} subagent/end events (got ${ends.length})`));
      }, timeoutMs);
      activeTimers.add(timer);
      const check = () => {
        if (ends.length >= count) {
          clearTimeout(timer);
          activeTimers.delete(timer);
          resolve();
        }
      };
      ctx.on('subagent/end', check);
      check();
    });

  let callSeq = 0;
  const execTool = async (agent, name, args = {}) => {
    const out = await ctx.tools.execute({
      agent,
      toolStep: ToolStep.capture(ctx.tools, agent),
      signal: AbortSignal.timeout(8_000),
      calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: `probe-${++callSeq}` }],
    });
    return out.results[0].result;
  };

  const cleanup = async () => {
    for (const t of activeTimers) clearTimeout(t);
    activeTimers.clear();
    await ctx.fiber.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
  };

  return { ctx, parent, starts, ends, waitForEnds, execTool, cleanup };
}

test('V32-PROBE-1: Real dsh-tool-subagent-control + dsh-session-query peer send_message corrects A from 143 to 183 across 2 sessions & 3 runs', async () => {
  let bSentMessageId = null;
  const harness = await bootRealHostProbe({
    mountSessionQuery: true,
    scripted: async (req) => {
      const text = extractUserText(req);
      const toolMessages = extractToolMessages(req);

      if (text.includes('ROLE:WORKER_A')) {
        const rows = parseOrderRows(text);
        if (text.includes('RECHECK_ALL_ROWS')) {
          return {
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: JSON.stringify({ agent: 'worker-a', mode: 'sum_all', total: sumAllRows(rows) }) }],
            },
          };
        }
        return {
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: JSON.stringify({ agent: 'worker-a', mode: 'first_per_id', total: sumFirstPerId(rows) }) }],
          },
        };
      }

      if (text.includes('ROLE:REVIEWER_B')) {
        if (toolMessages.length === 0) {
          return {
            message: {
              role: 'assistant',
              content: [
                {
                  type: 'tool-call',
                  id: 'b-send-1',
                  name: 'send_message',
                  arguments: JSON.stringify({
                    agent: 'worker-a',
                    message: 'RECHECK_ALL_ROWS: id 001 appears twice (60 and 40). Please sum all rows preserving leading zeros.',
                  }),
                },
              ],
            },
          };
        }
        const toolText = (toolMessages[0].content ?? []).map((c) => c.text ?? '').join('\n');
        const idMatch = toolText.match(/"messageId"\s*:\s*"([^"]+)"/) ?? toolText.match(/messageId[=:\s]+([a-zA-Z0-9_-]+)/);
        bSentMessageId = idMatch ? idMatch[1] : (toolText.trim() || null);
        const rows = parseOrderRows(text);
        return {
          message: {
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: JSON.stringify({ agent: 'reviewer-b', expectedAllRows: sumAllRows(rows), sentToolOutput: toolText }),
              },
            ],
          },
        };
      }

      return { message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } };
    },
  });

  try {
    const csv = '001,60\n002,83\n001,40';
    const spawnA = await harness.execTool(harness.parent, 'subagent', {
      name: 'worker-a',
      description: 'Initial calculator A',
      prompt: `ROLE:WORKER_A\n${csv}`,
    });
    assert.equal(spawnA.isError, false, `spawn worker-a failed: ${JSON.stringify(spawnA.error)}`);
    await harness.waitForEnds(1);
    const aSessionId = harness.ends[0].id;

    const spawnB = await harness.execTool(harness.parent, 'subagent', {
      name: 'reviewer-b',
      description: 'Independent reviewer B',
      prompt: `ROLE:REVIEWER_B\n${csv}`,
    });
    assert.equal(spawnB.isError, false, `spawn reviewer-b failed: ${JSON.stringify(spawnB.error)}`);
    await harness.waitForEnds(3);

    const childSessionIds = new Set(harness.ends.map((e) => e.id));
    const runIds = new Set(harness.ends.map((e) => e.runId));
    assert.equal(childSessionIds.size, 2, 'Expected 2 distinct child sessions (worker-a and reviewer-b)');
    assert.equal(runIds.size, 3, 'Expected 3 distinct runIds (A initial, B review, A revision)');
    assert.ok(bSentMessageId, 'Expected real send_message to return a non-empty confirmation');

    const bSessionId = [...childSessionIds].find((id) => id !== aSessionId);
    const aEnds = harness.ends.filter((e) => e.id === aSessionId);
    const bEnds = harness.ends.filter((e) => e.id === bSessionId);
    assert.equal(aEnds.length, 2, 'Expected worker-a to complete 2 runs (initial + revision)');
    assert.equal(bEnds.length, 1, 'Expected reviewer-b to complete 1 run');

    const aFirst = JSON.parse(extractLastAssistantText(aEnds[0]));
    const aRevised = JSON.parse(extractLastAssistantText(aEnds[1]));
    assert.equal(aFirst.total, 143);
    assert.equal(aRevised.total, 183);

    // Verify recipient session log contains real agent-message with senderSessionId === B's sessionId
    const observedA = await harness.ctx.sessionQuery.observeSession(aSessionId);
    try {
      const aEvents = observedA.events ?? [];
      const peerPromptEvent = aEvents.find(
        (ev) =>
          ev?.type === 'user/message' &&
          ev?.data?.source?.kind === 'agent-message' &&
          ev?.data?.source?.senderSessionId === bSessionId
      );
      assert.ok(peerPromptEvent, 'Expected recipient session to record user/message with source.kind=agent-message from reviewer-b');
    } finally {
      observedA[Symbol.dispose]?.();
    }
  } finally {
    await harness.cleanup();
  }
});

test('V32-PROBE-2: Input correction (row 3: 40 -> 41) keeps first-per-id at 143 while recalculated & reviewed totals become 184', async () => {
  const harness = await bootRealHostProbe({
    mountSessionQuery: true,
    scripted: async (req) => {
      const text = extractUserText(req);
      const toolMessages = extractToolMessages(req);
      const rows = parseOrderRows(text);

      if (text.includes('ROLE:WORKER_A')) {
        if (text.includes('RECHECK_ALL_ROWS')) {
          return {
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: JSON.stringify({ mode: 'sum_all', total: sumAllRows(rows) }) }],
            },
          };
        }
        return {
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: JSON.stringify({ mode: 'first_per_id', total: sumFirstPerId(rows) }) }],
          },
        };
      }

      if (text.includes('ROLE:REVIEWER_B')) {
        if (toolMessages.length === 0) {
          return {
            message: {
              role: 'assistant',
              content: [
                {
                  type: 'tool-call',
                  id: 'b-send-2',
                  name: 'send_message',
                  arguments: JSON.stringify({
                    agent: 'worker-a',
                    message: 'RECHECK_ALL_ROWS: please sum all rows on the corrected dataset (row 3 is 41).',
                  }),
                },
              ],
            },
          };
        }
        return {
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: JSON.stringify({ mode: 'review_all', total: sumAllRows(rows) }) }],
          },
        };
      }

      return { message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } };
    },
  });

  try {
    const updatedCsv = '001,60\n002,83\n001,41';
    const spawnA = await harness.execTool(harness.parent, 'subagent', {
      name: 'worker-a',
      description: 'Calculator A on corrected dataset',
      prompt: `ROLE:WORKER_A\n${updatedCsv}`,
    });
    assert.equal(spawnA.isError, false);
    await harness.waitForEnds(1);
    const aSessionId = harness.ends[0].id;

    const spawnB = await harness.execTool(harness.parent, 'subagent', {
      name: 'reviewer-b',
      description: 'Reviewer B on corrected dataset',
      prompt: `ROLE:REVIEWER_B\n${updatedCsv}`,
    });
    assert.equal(spawnB.isError, false);
    await harness.waitForEnds(3);

    const bSessionId = [...new Set(harness.ends.map((e) => e.id))].find((id) => id !== aSessionId);
    const aEnds = harness.ends.filter((e) => e.id === aSessionId);
    const bEnds = harness.ends.filter((e) => e.id === bSessionId);
    assert.equal(JSON.parse(extractLastAssistantText(aEnds[0])).total, 143);
    assert.equal(JSON.parse(extractLastAssistantText(aEnds[1])).total, 184);
    assert.equal(JSON.parse(extractLastAssistantText(bEnds[0])).total, 184);
  } finally {
    await harness.cleanup();
  }
});

test('V32-PROBE-3: Removing sessionQuery while keeping send_message fails cleanly when messaging an idle child session', async () => {
  let observedToolMsg = null;
  const harness = await bootRealHostProbe({
    mountSessionQuery: false,
    scripted: async (req) => {
      const text = extractUserText(req);
      const toolMessages = extractToolMessages(req);

      if (text.includes('ROLE:WORKER_A')) {
        return { message: { role: 'assistant', content: [{ type: 'text', text: 'IDLE_A_DONE' }] } };
      }

      if (text.includes('ROLE:REVIEWER_B')) {
        if (toolMessages.length === 0) {
          return {
            message: {
              role: 'assistant',
              content: [
                {
                  type: 'tool-call',
                  id: 'b-send-no-sq',
                  name: 'send_message',
                  arguments: JSON.stringify({ agent: 'worker-a', message: 'Ping idle A without sessionQuery' }),
                },
              ],
            },
          };
        }
        observedToolMsg = toolMessages[0];
        return {
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: JSON.stringify({ seenToolMessage: true }) }],
          },
        };
      }

      return { message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } };
    },
  });

  try {
    const spawnA = await harness.execTool(harness.parent, 'subagent', {
      name: 'worker-a',
      description: 'Idle target A',
      prompt: 'ROLE:WORKER_A',
    });
    assert.equal(spawnA.isError, false);
    await harness.waitForEnds(1);

    const spawnB = await harness.execTool(harness.parent, 'subagent', {
      name: 'reviewer-b',
      description: 'Sender B without sessionQuery',
      prompt: 'ROLE:REVIEWER_B',
    });
    assert.equal(spawnB.isError, false);
    await harness.waitForEnds(2);

    assert.ok(observedToolMsg, 'Expected send_message tool message to be returned to reviewer-b');
    const errText = (observedToolMsg.content ?? []).map((c) => c.text ?? '').join('\n');
    assert.match(errText, /sessionQuery|session/i, `Expected sessionQuery dependency error, got: ${errText}`);
    assert.doesNotMatch(errText, /"messageId"/, 'Must not return a messageId when send_message fails');
    assert.equal(observedToolMsg.isError, true, 'Expected send_message tool message to be flagged isError=true');
  } finally {
    await harness.cleanup();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import * as sessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import SubagentService from '@deepseek-ai/dsh-subagent';
import * as spawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process';
import * as toolSubagent from '@deepseek-ai/dsh-tool-subagent';
import * as plugin from '../../src/index.js';

async function setup(t, options = {}, config = {}) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await mountAgentLoopTestDependencies(ctx, options);
  await ctx.plugin(SkillRegistry);
  const pluginFiber = ctx.plugin(plugin, config);
  await pluginFiber;
  const h = await mountAgentLoopTestHarness(ctx);
  const a = await h.create('gih-v31-a');
  const b = await h.create('gih-v31-b');
  let seq = 0;
  async function call(agent, name, args = {}, toolStep = ToolStep.capture(ctx.tools, agent)) {
    const out = await ctx.tools.execute({
      agent,
      toolStep,
      signal: AbortSignal.timeout(5000),
      calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: 'v31-' + (++seq) }],
    });
    return out.results[0].result;
  }
  async function value(...args) {
    const result = await call(...args);
    assert.equal(result.isError, false, JSON.stringify(result.error));
    return result.value;
  }
  return { ctx, a, b, call, value };
}

test('M1 & M4: all 3 workModes expose exact initial tools (1/3/9) and allow zero-tool direct answers in real DSH AgentLoop', { timeout: 15000 }, async (t) => {
  const cases = [
    { workMode: 'autonomous', expectedCount: 1, expectedTools: ['cap_discover'], expectSkills: 0, expectStartupNote: false },
    { workMode: 'assisted', expectedCount: 3, expectedTools: ['cap_discover', 'cap_inspect', 'org_manage'], expectSkills: 10, expectStartupNote: true },
    { workMode: 'guided', expectedCount: 9, expectedTools: null, expectSkills: 10, expectStartupNote: true },
  ];

  for (const tc of cases) {
    const { ctx, a } = await setup(t, {}, { workMode: tc.workMode });
    const names = ctx.tools.getAll(a).map((d) => d.name);
    assert.equal(names.length, tc.expectedCount, `workMode=${tc.workMode} tool count mismatch: ${names}`);
    if (tc.expectedTools) {
      assert.deepEqual(names, tc.expectedTools);
    }
    assert.equal((await ctx.skills.list()).length, tc.expectSkills);

    const seenMessages = [];
    class DirectAnswer extends LlmAdapter {
      async *stream(opts) {
        seenMessages.push(opts.messages);
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '2 + 2 = 4' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
    ctx.llm.registerAdapter([`direct-${tc.workMode}`], new DirectAnswer());
    a.model.select({ provider: `direct-${tc.workMode}`, model: 'fixture' });
    a.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '2 + 2 等于几？' }] }));
    await a.whenIdle();

    assert.equal(seenMessages.length, 1, `workMode=${tc.workMode} should finish in 1 step with 0 tool calls`);
    const gihNotes = seenMessages[0].filter((m) => m.source?.kind === 'gih-dsh');
    if (tc.expectStartupNote) {
      assert.equal(gihNotes.length, 1);
      assert.doesNotMatch(gihNotes[0].content[0].text, /【GIH 执行指引】|起步两步|必须先/);
    } else {
      assert.equal(gihNotes.length, 1, 'v3.3 autonomous mode emits compact orientation under orientation: auto');
      assert.ok(Buffer.byteLength(gihNotes[0].content[0].text, 'utf8') <= 420);
      assert.match(gihNotes[0].content[0].text, /^GIH · /);
      assert.match(gihNotes[0].content[0].text, /cap_discover/);
    }
  }
});

test('L1 & L2: unknown runtime tool in real DSH host — discover, inspect, field-path error, execute, withdraw, re-register breaking schema marks experience stale', async (t) => {
  const { ctx, a, value, call } = await setup(t, {}, { workMode: 'assisted' });
  const toolName = 'gih_ext_score_v1';
  let v1Calls = 0;

  const disposeV1 = plugin.registerLocalProvider(ctx, {
    name: toolName,
    version: '1.0.0',
    description: '对数值数组计算加权分数的陌生运行时工具。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          scores: { type: 'array', items: { type: 'number' }, required: true },
        },
      },
    },
    outputSchema: { type: 'object', properties: { sum: { type: 'number' } } },
    examples: [{ input: { scores: [10, 20, 30] } }],
    counterexamples: [{ input: { scores: 'bad' }, reason: 'scores 必须是数字数组' }],
    limitations: '仅接受有限数值数组',
    execute: async ({ input }) => {
      v1Calls += 1;
      return { sum: input.scores.reduce((acc, n) => acc + n, 0) };
    },
  });

  const disc = await value(a, 'cap_discover', { query: '加权分数', installedOnly: true });
  assert.ok(disc.capabilities.some((c) => c.id === toolName));
  const pkt = await value(a, 'cap_inspect', { id: toolName, depth: 'learning' });
  assert.equal(pkt.capability.learning.examples[0].input.scores.length, 3);
  assert.equal(pkt.capability.learning.counterexamples.length, 1);

  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: [toolName, 'exp_record', 'exp_query'] } });
  const badRes = await call(a, toolName, { input: { scores: 'not-an-array' } });
  assert.equal(badRes.isError, true);
  assert.equal(v1Calls, 0);

  const goodOut = await value(a, toolName, { input: { scores: [10, 20, 30] } });
  assert.equal(goodOut.sum, 60);
  assert.equal(v1Calls, 1);

  const traces = (await value(a, 'cap_inspect', { id: toolName, depth: 'learning' })).recent_factual_traces;
  const goodTrace = traces.at(-1);
  assert.equal(goodTrace.ok, true);

  const exp = await value(a, 'exp_record', {
    taskContext: '数组求和',
    capabilityId: toolName,
    actionDescription: '传入 scores 数字数组',
    observedResultDescription: '返回 sum=60',
    interpretationDescription: 'gih_ext_score_v1 接受 input.scores 数字数组',
    traceIds: [goodTrace.trace_id],
  });
  assert.equal(exp.ok, true);

  disposeV1();
  const withdrawnRes = await call(a, toolName, { input: { scores: [10, 20, 30] } });
  assert.equal(withdrawnRes.isError, true, 'withdrawn v1 tool must fail execution');
  assert.equal(v1Calls, 1, 'withdrawn v1 tool must not execute again');

  const disposeV2 = plugin.registerLocalProvider(ctx, {
    name: toolName,
    version: '2.0.0',
    description: '改为接收 weights 对象的新版本。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          weights: { type: 'array', items: { type: 'number' }, required: true },
        },
      },
    },
    execute: async ({ input }) => ({ sum: input.weights.length }),
  });

  await value(a, 'cap_discover', { query: 'weights', installedOnly: true });
  const expAfterDrift = await value(a, 'exp_query', { id: exp.id });
  assert.equal(expAfterDrift.experiences[0].status, 'unverified_hypothesis');
  assert.equal(expAfterDrift.experiences[0].applicabilityFlags.stale, true);

  disposeV2();
});

test('R3 & R4: real DSH native subagent delegation spawns two real child sessions for order-audit CSV (183 vs 143 + 184 mutation) without prior cap_discover', { timeout: 20000 }, async (t) => {
  const persistRoot = mkdtempSync(join(tmpdir(), 'gih-dsh-subagent-'));
  const ctx = new Context();
  const activeTimers = new Set();
  t.after(async () => {
    for (const tm of activeTimers) clearTimeout(tm);
    await ctx.fiber.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
  });
  await mountAgentLoopTestDependencies(ctx, {});
  await ctx.plugin(sessionPersistenceJsonl, { root: persistRoot });
  const wdMap = new Map();
  ctx.provide('workingDirectory', {
    get: (s) => wdMap.get(s?.id ?? s) ?? process.cwd(),
    ensure: async (s) => wdMap.get(s?.id ?? s) ?? process.cwd(),
    set: async (s, dir) => { wdMap.set(s?.id ?? s, dir); return dir; },
  });
  if (!ctx.get('sessionProjections')) await ctx.plugin(SessionProjections);
  if (!ctx.get('systemPrompt')) await ctx.plugin(SystemPrompt);
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(SubagentService);
  await ctx.plugin(spawnInProcess);
  await ctx.plugin(toolSubagent, { provider: 'spawn', toolName: 'subagent' });
  await ctx.plugin(plugin, { workMode: 'guided' });

  // Dynamic CSV-parsing offline scripted LLM adapter (never hardcodes 183/143/184!)
  const parseOrderCsv = (text) => {
    const rows = [];
    for (const line of String(text).split(/\r?\n/)) {
      const m = /^(\d+),\s*(\d+(?:\.\d+)?)$/.exec(line.trim());
      if (m) rows.push({ id: m[1], amount: Number(m[2]) });
    }
    return rows;
  };

  const childComputations = [];
  class DynamicOrderAuditAdapter extends LlmAdapter {
    async *stream(opts) {
      const userTexts = opts.messages
        .filter((m) => m.role === 'user')
        .flatMap((m) => (Array.isArray(m.content) ? m.content.map((c) => c.text ?? '') : [String(m.content ?? '')]))
        .join('\n');
      const rows = parseOrderCsv(userTexts);
      let replyText = 'NO_CSV';
      if (userTexts.includes('MODE:SUM_ALL')) {
        const sumAll = rows.reduce((acc, r) => acc + r.amount, 0);
        const dupMap = new Map();
        for (const r of rows) dupMap.set(r.id, (dupMap.get(r.id) ?? 0) + r.amount);
        const out = { mode: 'sum_all', rowCount: rows.length, sumAll, dup001: dupMap.get('001') ?? 0 };
        childComputations.push(out);
        replyText = JSON.stringify(out);
      } else if (userTexts.includes('MODE:GROUP_DEDUP')) {
        const byId = {};
        const firstSeen = new Map();
        for (const r of rows) {
          byId[r.id] = (byId[r.id] ?? 0) + r.amount;
          if (!firstSeen.has(r.id)) firstSeen.set(r.id, r.amount);
        }
        const sumFirst = [...firstSeen.values()].reduce((acc, v) => acc + v, 0);
        const out = { mode: 'group_dedup', byId, sumFirst };
        childComputations.push(out);
        replyText = JSON.stringify(out);
      }
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: replyText } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['order-audit-offline'], new DynamicOrderAuditAdapter());

  const h = await mountAgentLoopTestHarness(ctx);
  const parent = await h.create('gih-real-parent', { provider: 'order-audit-offline', model: 'scripted-v1' });

  // Track real host-emitted subagent lifecycle events (test NEVER emits them!)
  const realStarts = [];
  const realEnds = [];
  const endedPromise = (targetCount) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        reject(new Error(`Timed out waiting for ${targetCount} real subagent/end events (got ${realEnds.length})`));
      }, 12000);
      activeTimers.add(timer);
      const check = () => {
        if (realEnds.length >= targetCount) {
          clearTimeout(timer);
          activeTimers.delete(timer);
          resolve();
        }
      };
      ctx.on('subagent/end', () => check());
      check();
    });
  ctx.on('subagent/start', (info) => realStarts.push(info));
  ctx.on('subagent/end', (info) => realEnds.push(info));

  let seq = 0;
  async function execTool(agent, name, args = {}) {
    const out = await ctx.tools.execute({
      agent,
      toolStep: ToolStep.capture(ctx.tools, agent),
      signal: AbortSignal.timeout(8000),
      calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: 'real-' + (++seq) }],
    });
    const res = out.results[0].result;
    assert.equal(res.isError, false, `${name} failed: ${JSON.stringify(res.error)}`);
    return res.value;
  }

  // Round 1 CSV: 001,60 / 002,83 / 001,40 -> all=183, dup 001=100, keep-first=143
  const csv1 = '001,60\n002,83\n001,40';

  const created = await execTool(parent, 'org_manage', {
    action: 'sketch_org',
    params: {
      schemaVersion: 2,
      goal: { objective: '订单 CSV 双执行者核对（保留全部行）', constraints: ['保留前导零 001'], acceptance: ['双执行者交叉核对一致'] },
      roles: [
        { id: 'sum_exec', duty: '逐行求和' },
        { id: 'group_exec', duty: '按编号分组与去重复核' },
      ],
      relations: [
        { relationId: 'rel_cross_1', from: 'sum_exec', to: 'group_exec', kind: 'reviews' },
        { relationId: 'rel_cross_2', from: 'group_exec', to: 'sum_exec', kind: 'reviews' },
      ],
      tasks: [
        { id: 't_sum', owner: 'sum_exec', output: '逐行合计' },
        { id: 't_group', owner: 'group_exec', output: '分组与首行合计' },
      ],
    },
  });
  assert.equal(created.ok, true);
  const planId = created.planId;
  await execTool(parent, 'org_manage', { action: 'activate_org', params: { planId } });

  const prepA = await execTool(parent, 'org_manage', { action: 'prepare_assignment', params: { planId, taskId: 't_sum' } });
  const prepB = await execTool(parent, 'org_manage', { action: 'prepare_assignment', params: { planId, taskId: 't_group', outputContract: { sumAll: { sourcePath: 'byId', op: 'sum_values' }, dup001: { sourcePath: 'byId.001', op: 'field' } } } });

  // Invoke REAL DSH native `subagent` tool TWICE without ever calling `cap_discover` first!
  const waitRound1 = endedPromise(2);
  const subA = await execTool(parent, 'subagent', {
    name: 'sum-worker',
    description: 'Sum all order rows',
    prompt: `MODE:SUM_ALL\n<material>\n${csv1}\n</material>`,
  });
  const subB = await execTool(parent, 'subagent', {
    name: 'group-worker',
    description: 'Group by order_id and compute keep-first total',
    prompt: `MODE:GROUP_DEDUP\n<material>\n${csv1}\n</material>`,
  });
  assert.equal(subA.kind, 'activation');
  assert.equal(subB.kind, 'activation');
  await waitRound1;

  // Verify TWO distinct real child sessions ran via real DSH subagent/start & subagent/end
  assert.equal(realStarts.length, 2);
  assert.equal(realEnds.length, 2);
  assert.notEqual(realStarts[0].id, realStarts[1].id, 'must spawn two distinct child sessions');
  assert.equal(realStarts[0].parentSessionId, parent.id);
  assert.equal(realStarts[1].parentSessionId, parent.id);

  // Verify actual dynamic computation results from the two real child sessions
  const sumRes1 = childComputations.find((c) => c.mode === 'sum_all');
  const grpRes1 = childComputations.find((c) => c.mode === 'group_dedup');
  assert.equal(sumRes1.sumAll, 183);
  assert.equal(sumRes1.dup001, 100);
  assert.equal(grpRes1.byId['001'], 100);
  assert.equal(grpRes1.byId['002'], 83);
  assert.equal(grpRes1.sumFirst, 143);

  // Bind the real host-observed receipts.
  const statusUnbound = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
  assert.equal(statusUnbound.unmatchedReceipts.length, 2, `expected exactly 2 observed receipts, got ${statusUnbound.unmatchedReceipts.length}`);
  const rcptA = statusUnbound.unmatchedReceipts.find((r) => r.agentName === subA.name);
  const rcptB = statusUnbound.unmatchedReceipts.find((r) => r.agentName === subB.name);
  assert.ok(rcptA && rcptB, 'both real subagent receipts must be observed without prior cap_discover');

  const boundA = await execTool(parent, 'org_manage', {
    action: 'bind_assignment',
    params: { assignmentId: prepA.assignmentId, receiptRef: rcptA.receiptRef },
  });
  const boundB = await execTool(parent, 'org_manage', {
    action: 'bind_assignment',
    params: { assignmentId: prepB.assignmentId, receiptRef: rcptB.receiptRef },
  });
  assert.equal(boundA.ok, true, JSON.stringify(boundA));
  assert.equal(boundB.ok, true, JSON.stringify(boundB));
  assert.notEqual(boundA.childSessionId, boundB.childSessionId);

  const statusBound = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
  assert.equal(statusBound.uniqueParticipants, 2);
  assert.equal(statusBound.totalRuns, 2);

  // Record v1 (183) deliverables from BOTH independent real child sessions on the same inputRef
  const groupSumAll = Object.values(grpRes1.byId).reduce((acc, v) => acc + v, 0);
  const deliv183A = await execTool(parent, 'org_manage', {
    action: 'record_deliverable',
    params: {
      assignmentId: prepA.assignmentId,
      goalVersion: 1,
      inputRef: 'orders_csv_v1',
      inputMaterial: csv1,
      structuredOutput: { sumAll: sumRes1.sumAll, dup001: sumRes1.dup001 },
      summary: `sumAll=${sumRes1.sumAll}, dup001=${sumRes1.dup001}`,
    },
  });
  const deliv183B = await execTool(parent, 'org_manage', {
    action: 'record_deliverable',
    params: {
      assignmentId: prepB.assignmentId,
      goalVersion: 1,
      inputRef: 'orders_csv_v1',
      inputMaterial: csv1,
      structuredOutput: { sumAll: groupSumAll, dup001: grpRes1.byId['001'], sumFirst: grpRes1.sumFirst },
      projections: [
        { targetField: 'sumAll', sourcePath: 'byId', op: 'sum_values' },
        { targetField: 'dup001', sourcePath: 'byId.001', op: 'field' },
      ],
      summary: `groupSumAll=${groupSumAll}, dup001=${grpRes1.byId['001']}, sumFirst=${grpRes1.sumFirst}`,
    },
  });
  assert.equal(deliv183A.ok, true);
  assert.equal(deliv183B.ok, true);

  // 1) Bare runId MUST NOT pass independent_verification
  const bareRunReject = await execTool(parent, 'org_manage', {
    action: 'accept_deliverable',
    params: {
      assignmentId: prepA.assignmentId,
      resultId: deliv183A.entry.resultId,
      passed: true,
      verifiedBy: 'group_exec',
      verificationType: 'independent_verification',
      verificationRef: boundB.runIds[0],
      checkSummary: '仅传裸 runId 不应通过',
    },
  });
  assert.equal(bareRunReject.ok, false);
  assert.equal(bareRunReject.code, 'MISSING_VERIFICATION_EVIDENCE');

  // 2) Negative tamper test: tampered 999 fails Path B structured comparison and leaves NO accepted flag!
  const delivTampered999 = await execTool(parent, 'org_manage', {
    action: 'record_deliverable',
    params: {
      assignmentId: prepA.assignmentId,
      goalVersion: 1,
      inputRef: 'orders_csv_v1',
      inputMaterial: csv1,
      structuredOutput: { sumAll: 999, dup001: sumRes1.dup001 },
      summary: 'sumAll=999, dup001=100 (tampered)',
    },
  });
  const cmpTampered = await execTool(parent, 'org_manage', {
    action: 'compare_deliverables',
    params: {
      primaryAssignmentId: prepA.assignmentId,
      primaryResultId: delivTampered999.entry.resultId,
      peerAssignmentId: prepB.assignmentId,
      peerResultId: deliv183B.entry.resultId,
      fields: ['sumAll', 'dup001'],
    },
  });
  assert.equal(cmpTampered.ok, true);
  assert.equal(cmpTampered.passed, false);
  const accTampered = await execTool(parent, 'org_manage', {
    action: 'accept_deliverable',
    params: {
      assignmentId: prepA.assignmentId,
      resultId: delivTampered999.entry.resultId,
      passed: true,
      verifiedBy: 'group_exec',
      verificationType: 'independent_verification',
      verificationRef: cmpTampered.verificationId,
      checkSummary: '篡改值 999 不应被接受',
    },
  });
  assert.equal(accTampered.ok, false);
  assert.equal(accTampered.code, 'VERIFICATION_FAILED');
  const statusAfterTamper = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
  assert.equal(statusAfterTamper.assignments.find((a) => a.assignmentId === prepA.assignmentId).accepted, false);

  // 3) Positive Path B structured comparison for genuine 183 -> accept_deliverable PASSES!
  const cmp183 = await execTool(parent, 'org_manage', {
    action: 'compare_deliverables',
    params: {
      primaryAssignmentId: prepA.assignmentId,
      primaryResultId: deliv183A.entry.resultId,
      peerAssignmentId: prepB.assignmentId,
      peerResultId: deliv183B.entry.resultId,
      fields: ['sumAll', 'dup001'],
    },
  });
  assert.equal(cmp183.ok, true);
  assert.equal(cmp183.passed, true);
  const acc183 = await execTool(parent, 'org_manage', {
    action: 'accept_deliverable',
    params: {
      assignmentId: prepA.assignmentId,
      resultId: deliv183A.entry.resultId,
      passed: true,
      verifiedBy: 'group_exec',
      verificationType: 'independent_verification',
      verificationRef: cmp183.verificationId,
      checkSummary: 'group-worker 结构化比对 sumAll=183, dup001=100 一致',
    },
  });
  assert.equal(acc183.ok, true, JSON.stringify(acc183));

  // 4) Two participants record a verifiable dissent with observed session/run provenance
  const revDissent = await execTool(parent, 'org_manage', {
    action: 'revise_org',
    params: {
      planId,
      expectedRevision: 1,
      changes: {
        addDissent: {
          id: 'dis_dup_policy',
          authorRole: 'group_exec',
          summary: '编号 001 存在重复行（60 与 40），需确认按全部行 183 还是保留首行 143',
          evidence: `dup001=100 vs sumFirst=143`,
          nextCheck: '等待用户确认去重口径',
          sourceSessionId: boundB.childSessionId,
          sourceRunId: boundB.runIds[0],
          targetResultId: deliv183A.entry.resultId,
        },
      },
      reason: '记录双执行者关于重复订单编号的真实异议',
    },
  });
  assert.equal(revDissent.ok, true);
  assert.equal(revDissent.plan.dissents.length, 1);
  assert.equal(revDissent.plan.dissents[0].sourceSessionId, boundB.childSessionId);

  // 5) User changes goal to goalVersion=2 (keep first row -> 143); late v1 result (183) cannot overwrite v2!
  const rev = await execTool(parent, 'org_manage', {
    action: 'revise_org',
    params: { planId, expectedRevision: 2, changes: { updateGoal: { objective: '改为保留首行去重求和（预期 143）' } } },
  });
  assert.equal(rev.ok, true);
  assert.equal(rev.plan.goal.version, 2);

  // After goal bump, old v1 acceptance must no longer report as accepted for v2!
  const statusAfterBump = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
  assert.equal(statusAfterBump.assignments.find((a) => a.assignmentId === prepA.assignmentId).accepted, false);

  const deliv143 = await execTool(parent, 'org_manage', {
    action: 'record_deliverable',
    params: {
      assignmentId: prepB.assignmentId,
      goalVersion: 2,
      inputRef: 'orders_csv_v1',
      structuredOutput: { sumFirst: grpRes1.sumFirst },
      summary: `sumFirst=${grpRes1.sumFirst}`,
    },
  });
  assert.equal(deliv143.ok, true);
  assert.equal(deliv143.stale, false);

  const late183 = await execTool(parent, 'org_manage', {
    action: 'record_deliverable',
    params: { assignmentId: prepB.assignmentId, goalVersion: 1, summary: '迟到旧版 183' },
  });
  assert.equal(late183.ok, true);
  assert.equal(late183.stale, true);
  assert.equal(late183.routedToHistory, true);

  // 6) Old goalVersion=1 run (boundA.runIds[0]) CANNOT verify new goalVersion=2 deliverable (143)!
  const staleVerif = await execTool(parent, 'org_manage', {
    action: 'record_verification',
    params: {
      assignmentId: prepB.assignmentId,
      resultId: deliv143.entry.resultId,
      verifierRunId: boundA.runIds[0],
      checks: [{ name: 'sumFirst', passed: true, expected: 143, actual: 143 }],
      passed: true,
      summary: '试图用旧 goalVersion=1 运行证明 v2',
    },
  });
  assert.equal(staleVerif.ok, false);
  assert.equal(staleVerif.code, 'STALE_VERIFIER_GOAL_VERSION');
  const statusStillUnaccepted = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
  assert.equal(statusStillUnaccepted.assignments.find((a) => a.assignmentId === prepB.assignmentId).accepted, false);

  // 7) Spawn a REAL fresh goalVersion=2 independent verifier subagent for 143 -> Path A attestation PASSES!
  const waitV2Verifier = endedPromise(3);
  const subV2Verif = await execTool(parent, 'subagent', {
    name: 'v2-dedup-verifier',
    description: 'Independently verify keep-first-row sum under goalVersion=2',
    prompt: `MODE:GROUP_DEDUP\n<material>\n${csv1}\n</material>`,
  });
  assert.equal(subV2Verif.kind, 'activation');
  await waitV2Verifier;
  const v2VerifRunId = realEnds[2].runId;
  const v2VerifComp = childComputations.at(-1);
  assert.equal(v2VerifComp.sumFirst, 143);

  const att143 = await execTool(parent, 'org_manage', {
    action: 'record_verification',
    params: {
      assignmentId: prepB.assignmentId,
      resultId: deliv143.entry.resultId,
      verifierRunId: v2VerifRunId,
      verifierRole: 'v2_verifier',
      checks: [{ name: 'sumFirst', passed: true, expected: 143, actual: v2VerifComp.sumFirst }],
      passed: true,
      summary: 'goalVersion=2 独立子会话复核保留首行去重 60+83=143 一致',
    },
  });
  assert.equal(att143.ok, true, JSON.stringify(att143));

  const acc143 = await execTool(parent, 'org_manage', {
    action: 'accept_deliverable',
    params: {
      assignmentId: prepB.assignmentId,
      resultId: deliv143.entry.resultId,
      passed: true,
      verifiedBy: 'v2_verifier',
      verificationType: 'independent_verification',
      verificationRef: att143.verificationId,
      checkSummary: '按 goalVersion=2 独立核验证明通过 143',
    },
  });
  assert.equal(acc143.ok, true, JSON.stringify(acc143));

  const statusAfterV2 = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
  const asgnBStatus = statusAfterV2.assignments.find((a) => a.assignmentId === prepB.assignmentId);
  assert.equal(asgnBStatus.accepted, true);
  assert.equal(asgnBStatus.staleResultCount, 1);

  // Dynamic input mutation anti-hardcoding proof: change 3rd row 40 -> 41 (184 vs 143)!
  const csv2 = '001,60\n002,83\n001,41';
  const waitRound2 = endedPromise(5);
  await execTool(parent, 'subagent', {
    name: 'sum-worker-mutated',
    description: 'Sum mutated order rows',
    prompt: `MODE:SUM_ALL\n<material>\n${csv2}\n</material>`,
  });
  await execTool(parent, 'subagent', {
    name: 'group-worker-mutated',
    description: 'Group mutated order rows',
    prompt: `MODE:GROUP_DEDUP\n<material>\n${csv2}\n</material>`,
  });
  await waitRound2;

  const sumRes2 = childComputations.filter((c) => c.mode === 'sum_all').at(-1);
  const grpRes2 = childComputations.filter((c) => c.mode === 'group_dedup').at(-1);
  assert.equal(sumRes2.sumAll, 184, 'mutated CSV row 40->41 must change raw sum from 183 to 184');
  assert.equal(sumRes2.dup001, 101);
  assert.equal(grpRes2.sumFirst, 143, 'keep-first-row sum must remain 143');
});

test('R5: real DSH host without subagent/team plugins truthfully degrades to single-agent with zero agents started', async (t) => {
  const { a, value } = await setup(t, {}, { workMode: 'guided' });
  const created = await value(a, 'org_manage', {
    action: 'sketch_org',
    params: {
      schemaVersion: 2,
      goal: { objective: '无子代理宿主降级验证' },
      roles: [{ id: 'worker', duty: '执行' }],
      relations: [],
      tasks: [{ id: 't1', owner: 'worker', output: '结果' }],
    },
  });
  const prep = await value(a, 'org_manage', {
    action: 'prepare_assignment',
    params: { planId: created.planId, taskId: 't1' },
  });
  assert.equal(prep.ok, true);
  assert.equal(prep.agentsStarted, 0);
  assert.ok(prep.unenforceableConstraints.some((c) => c.constraint === 'no_host_delegation'));
});

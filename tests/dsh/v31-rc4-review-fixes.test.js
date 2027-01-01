import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { interruptedTurnClosers } from '@deepseek-ai/dsh-session';
import { modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import * as sessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import SubagentService from '@deepseek-ai/dsh-subagent';
import * as spawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process';
import * as toolSubagent from '@deepseek-ai/dsh-tool-subagent';
import * as gih from '../../src/index.js';

function createCollabHarness(scriptedCallback) {
  const activeTimers = new Set();
  return {
    activeTimers,
    async boot() {
      const persistRoot = mkdtempSync(join(tmpdir(), 'gih-dsh-rc4-'));
      const ctx = new Context();
      await mountAgentLoopTestDependencies(ctx, {});
      await ctx.plugin(sessionPersistenceJsonl, { root: persistRoot });
      ctx.provide('sessionQuery', {
        async observeSession(sessionId, opts = {}) {
          const live = ctx.agents?.get?.(sessionId)?.session ?? ctx.sessionStore?.get?.(sessionId);
          if (live) {
            const proj = ctx.sessionProjections.getProjections(live);
            const events = typeof live.getEvents === 'function' ? live.getEvents() : [...(live.events ?? [])];
            return {
              eventState: live.eventState,
              header: live.header,
              inheritedEventCount: live.inheritedEventCount ?? 0,
              persistedEventCount: events.length,
              events,
              projections: proj,
              [Symbol.dispose]() {},
            };
          }
          const handle = await ctx.sessionPersistence.open(sessionId, 'read', opts);
          let read;
          try {
            read = await handle.read(0, undefined, opts);
          } finally {
            await handle.close();
          }
          const events = [...read.events, ...interruptedTurnClosers(read.events)];
          // Fold subagent, subagentCatalog & modelSelection projections from persisted events
          let subagent = null;
          let catalog = undefined;
          let msState = modelSelectionProjectionDefinition.init(handle.header, handle.inheritedEventCount);
          for (const ev of events) {
            msState = modelSelectionProjectionDefinition.apply(msState, ev);
            if (ev.type === 'subagent/descriptor' && ev.seq >= handle.inheritedEventCount) {
              subagent = { seq: ev.seq, mode: ev.mode, provider: ev.provider };
            }
            if (ev.type === 'subagent/catalog' && ev.seq >= handle.inheritedEventCount) {
              if (!catalog) catalog = [];
              if (Array.isArray(ev.entries)) catalog = ev.entries;
              else if (ev.entry) catalog = [...catalog.filter((e) => e.id !== ev.entry.id), ev.entry];
            }
          }
          const modelSelection = modelSelectionProjectionDefinition.wire?.view
            ? modelSelectionProjectionDefinition.wire.view(msState)
            : msState;
          return {
            eventState: read.eventState,
            header: handle.header,
            inheritedEventCount: handle.inheritedEventCount,
            persistedEventCount: read.events.length,
            events,
            projections: {
              values: {
                ...(subagent ? { subagent } : {}),
                ...(catalog ? { subagentCatalog: catalog } : {}),
                modelSelection,
              },
            },
            [Symbol.dispose]() {},
          };
        },
      });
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
      // Register DSH native send_message tool backed directly by real ctx.subagents.sendMessage
      ctx.tools.register(defineTool({
        name: 'send_message',
        description: 'Deliver a message to another agent in the subagent tree.',
        parameters: {
          agent: { type: 'string', required: true },
          message: { type: 'string', required: true },
        },
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { messageId: { type: 'string', required: true } } },
          render: (args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        async execute(args, exec) {
          const targetId = await ctx.subagents.resolveName(exec.agent, args.agent, exec.signal);
          const messageId = await ctx.subagents.sendMessage(
            exec.agent,
            targetId,
            [{ type: 'text', text: args.message }],
            { signal: exec.signal }
          );
          return { messageId };
        },
      }));
      await ctx.plugin(gih, { workMode: 'guided' });

      class ScriptedAdapter extends LlmAdapter {
        async *stream(opts) {
          const reply = await scriptedCallback(opts);
          const blocks = reply?.message?.content ?? [{ type: 'text', text: '' }];
          for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i];
            yield { type: 'block-start', index: i, blockType: b.type ?? 'text' };
            yield { type: 'block-end', index: i, block: b };
          }
          yield { type: 'finish', reason: { kind: 'stop' } };
        }
      }
      ctx.llm.registerAdapter(['rc4-offline'], new ScriptedAdapter());

      const h = await mountAgentLoopTestHarness(ctx);
      const parent = await h.create('gih-rc4-parent', { provider: 'rc4-offline', model: 'scripted-v1' });
      const realStarts = [];
      const realEnds = [];
      ctx.on('subagent/start', (info) => realStarts.push(info));
      ctx.on('subagent/end', (info) => realEnds.push(info));

      const endedPromise = (targetCount) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            activeTimers.delete(timer);
            reject(new Error(`Timed out waiting for ${targetCount} subagent/end events (got ${realEnds.length})`));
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

      let seq = 0;
      const execTool = async (agent, name, args = {}, { allowError = false } = {}) => {
        const out = await ctx.tools.execute({
          agent,
          toolStep: ToolStep.capture(ctx.tools, agent),
          signal: AbortSignal.timeout(8000),
          calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: 'rc4-' + (++seq) }],
        });
        const res = out.results[0].result;
        if (!allowError) {
          assert.equal(res.isError, false, `${name} failed: ${JSON.stringify(res.error)}`);
        }
        return allowError ? res : res.value;
      };

      const cleanup = async () => {
        for (const t of activeTimers) clearTimeout(t);
        activeTimers.clear();
        await ctx.fiber.dispose();
        rmSync(persistRoot, { recursive: true, force: true });
      };

      return { ctx, parent, realStarts, realEnds, endedPromise, execTool, cleanup };
    },
  };
}

function extractUserText(req) {
  return (req?.messages ?? [])
    .filter((m) => m.role === 'user')
    .flatMap((m) => (Array.isArray(m.content) ? m.content.map((c) => c.text ?? '') : [String(m.content ?? '')]))
    .join('\n');
}

function parseOrdersCsv(text) {
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^\d+,\d+$/.test(l))
    .map((l) => {
      const [id, amt] = l.split(',');
      return { id, amt: Number(amt) };
    });
  return rows;
}

// =============================================================================
// 1. A1-A3, B1-B3, D1 + Positive 183 & 143 Controls in Real DSH Host
// =============================================================================

test('RC4-1: Real DSH host enforces provenance, computed checks, partial coverage, summary honesty, and dissent verification (A1-A3, B1-B3, D1)', async () => {
  const harness = createCollabHarness(async (req) => {
    const joined = extractUserText(req);
    if (joined.includes('MODE:NO_CSV')) {
      return {
        message: { role: 'assistant', content: [{ type: 'text', text: 'NO_CSV' }] },
        stopReason: 'end_turn',
      };
    }
    const rows = parseOrdersCsv(joined);
    if (joined.includes('MODE:SUM_ALL')) {
      const sumAll = rows.reduce((a, r) => a + r.amt, 0);
      const dup001 = rows.filter((r) => r.id === '001').reduce((a, r) => a + r.amt, 0);
      return {
        message: { role: 'assistant', content: [{ type: 'text', text: JSON.stringify({ mode: 'sum_all', sumAll, dup001 }) }] },
        stopReason: 'end_turn',
      };
    }
    if (joined.includes('MODE:GROUP_DEDUP')) {
      const byId = {};
      const firstById = {};
      for (const r of rows) {
        byId[r.id] = (byId[r.id] ?? 0) + r.amt;
        if (!(r.id in firstById)) firstById[r.id] = r.amt;
      }
      const sumFirst = Object.values(firstById).reduce((a, v) => a + v, 0);
      return {
        message: { role: 'assistant', content: [{ type: 'text', text: JSON.stringify({ mode: 'group_dedup', byId, sumFirst }) }] },
        stopReason: 'end_turn',
      };
    }
    return {
      message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] },
      stopReason: 'end_turn',
    };
  });

  const { parent, realEnds, endedPromise, execTool, cleanup } = await harness.boot();
  try {
    const csv1 = '001,60\n002,83\n001,40';
    const sk = await execTool(parent, 'org_manage', {
      action: 'sketch_org',
      params: {
        schemaVersion: 2,
        goal: { objective: '订单核对（保留全部行）', constraints: ['保留前导零'], acceptance: ['双执行者交叉核对一致'] },
        roles: [
          { id: 'sum_exec', duty: '逐行求和' },
          { id: 'grp_exec', duty: '分组复核' },
        ],
        relations: [{ relationId: 'r1', from: 'grp_exec', to: 'sum_exec', kind: 'reviews' }],
        tasks: [
          { id: 't_sum', owner: 'sum_exec', output: '逐行合计' },
          { id: 't_grp', owner: 'grp_exec', output: '分组与去重合计' },
        ],
      },
    });
    const planId = sk.planId;
    await execTool(parent, 'org_manage', { action: 'activate_org', params: { planId } });
    const prepA = await execTool(parent, 'org_manage', { action: 'prepare_assignment', params: { planId, taskId: 't_sum' } });
    const prepB = await execTool(parent, 'org_manage', { action: 'prepare_assignment', params: { planId, taskId: 't_grp', outputContract: { sumAll: { from: 'byId', op: 'sum_values' }, dup001: { from: 'byId.001', op: 'field' } } } });
    const wait2 = endedPromise(2);
    const subA = await execTool(parent, 'subagent', { name: 'sum-w', description: 'sum', prompt: `MODE:SUM_ALL\n<material>\n${csv1}\n</material>` });
    const subB = await execTool(parent, 'subagent', { name: 'grp-w', description: 'group', prompt: `MODE:GROUP_DEDUP\n<material>\n${csv1}\n</material>` });
    await wait2;


    const st0 = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    const rcptA = st0.unmatchedReceipts.find((r) => r.agentName === subA.name);
    const rcptB = st0.unmatchedReceipts.find((r) => r.agentName === subB.name);
    const boundA = await execTool(parent, 'org_manage', { action: 'bind_assignment', params: { assignmentId: prepA.assignmentId, receiptRef: rcptA.receiptRef } });
    const boundB = await execTool(parent, 'org_manage', { action: 'bind_assignment', params: { assignmentId: prepB.assignmentId, receiptRef: rcptB.receiptRef } });
    assert.equal(boundA.ok, true);
    assert.equal(boundB.ok, true);

    // Record genuine 183 deliverables (B uses reproducible projection from byId)
    const dGoodA = await execTool(parent, 'org_manage', {
      action: 'record_deliverable',
      params: { assignmentId: prepA.assignmentId, goalVersion: 1, inputRef: 'orders_v1', inputMaterial: csv1, structuredOutput: { sumAll: 183, dup001: 100 }, summary: 'sumAll=183, dup001=100' },
    });
    const dGoodB = await execTool(parent, 'org_manage', {
      action: 'record_deliverable',
      params: {
        assignmentId: prepB.assignmentId,
        goalVersion: 1,
        inputRef: 'orders_v1',
        inputMaterial: csv1,
        structuredOutput: { sumAll: 183, dup001: 100, sumFirst: 143 },
        projections: { sumAll: { op: 'sum_values', from: 'byId' }, dup001: { op: 'field', from: 'byId.001' } },
        summary: 'groupSumAll=183, dup001=100',
      },
    });
    assert.equal(dGoodA.entry.hostCorroborated, true);
    assert.equal(dGoodB.entry.hostCorroborated, true);

    // Tampered 999 deliverable on A
    const d999A = await execTool(parent, 'org_manage', {
      action: 'record_deliverable',
      params: { assignmentId: prepA.assignmentId, goalVersion: 1, inputRef: 'orders_v1', inputMaterial: csv1, structuredOutput: { sumAll: 999, dup001: 100 }, summary: 'sumAll=999, dup001=100' },
    });
    assert.equal(d999A.entry.hostCorroborated, false);
    assert.equal(d999A.entry.outputProvenance, 'coordinator_transcription');

    // A1: expected 183 vs actual 999 with passed: true -> REJECTED!
    const a1 = await execTool(parent, 'org_manage', {
      action: 'record_verification',
      params: {
        assignmentId: prepA.assignmentId,
        resultId: d999A.entry.resultId,
        verifierRunId: boundB.runIds[0],
        checks: [{ name: 'sumAll', expected: 183, actual: 999, passed: true }],
        passed: true,
      },
    });
    assert.equal(a1.ok, false);
    assert.equal(a1.code, 'INCONSISTENT_VERIFICATION_CHECKS');

    // A2: deliverable holds 999, parent claims actual: 183 -> REJECTED!
    const a2 = await execTool(parent, 'org_manage', {
      action: 'record_verification',
      params: {
        assignmentId: prepA.assignmentId,
        resultId: d999A.entry.resultId,
        verifierRunId: boundB.runIds[0],
        checks: [{ name: 'sumAll', expected: 183, actual: 183, passed: true }],
        passed: true,
      },
    });
    assert.equal(a2.ok, false);
    assert.equal(a2.code, 'VERIFICATION_TARGET_VALUE_MISMATCH');

    // A3: unrelated NO_CSV subagent cannot attest 183 -> REJECTED!
    const wait3 = endedPromise(3);
    await execTool(parent, 'subagent', { name: 'nocsv-w', description: 'unrelated', prompt: 'MODE:NO_CSV' });
    await wait3;
    const noCsvRunId = realEnds[2].runId;
    const a3 = await execTool(parent, 'org_manage', {
      action: 'record_verification',
      params: {
        assignmentId: prepA.assignmentId,
        resultId: dGoodA.entry.resultId,
        verifierRunId: noCsvRunId,
        checks: [{ name: 'sumAll', expected: 183, actual: 183, passed: true }],
        passed: true,
      },
    });
    assert.equal(a3.ok, false);
    assert.equal(a3.code, 'UNCORROBORATED_VERIFIER_OUTPUT');

    // B1: sumAll conflicts (999 vs 183); partial dup001 comparison passes locally but CANNOT approve full deliverable!
    const cmpFullFail = await execTool(parent, 'org_manage', {
      action: 'compare_deliverables',
      params: {
        primaryAssignmentId: prepA.assignmentId,
        primaryResultId: d999A.entry.resultId,
        peerAssignmentId: prepB.assignmentId,
        peerResultId: dGoodB.entry.resultId,
        fields: ['sumAll', 'dup001'],
      },
    });
    assert.equal(cmpFullFail.passed, false);
    assert.deepEqual(cmpFullFail.conflictingFields, ['sumAll']);

    const cmpPartial = await execTool(parent, 'org_manage', {
      action: 'compare_deliverables',
      params: {
        primaryAssignmentId: prepA.assignmentId,
        primaryResultId: d999A.entry.resultId,
        peerAssignmentId: prepB.assignmentId,
        peerResultId: dGoodB.entry.resultId,
        fields: ['dup001'],
      },
    });
    assert.equal(cmpPartial.ok, true);
    assert.equal(cmpPartial.passed, true);
    assert.equal(cmpPartial.coverageScope, 'partial_with_conflicts');
    assert.deepEqual(cmpPartial.conflictingFields, ['sumAll']);

    const accPartialReject = await execTool(parent, 'org_manage', {
      action: 'accept_deliverable',
      params: {
        assignmentId: prepA.assignmentId,
        resultId: d999A.entry.resultId,
        passed: true,
        verificationType: 'independent_verification',
        verificationRef: cmpPartial.verificationId,
        checkSummary: '尝试拿局部 dup001 通过整体验收',
      },
    });
    assert.equal(accPartialReject.ok, false);
    assert.equal(accPartialReject.code, 'UNRESOLVED_FIELD_CONFLICT');

    // B2: parent transcribes 999 under BOTH sessions -> NOT independent evidence!
    const d999B = await execTool(parent, 'org_manage', {
      action: 'record_deliverable',
      params: { assignmentId: prepB.assignmentId, goalVersion: 1, inputRef: 'orders_v1', structuredOutput: { sumAll: 999 }, summary: '999' },
    });
    assert.equal(d999B.entry.hostCorroborated, false);
    const cmpBoth999 = await execTool(parent, 'org_manage', {
      action: 'compare_deliverables',
      params: {
        primaryAssignmentId: prepA.assignmentId,
        primaryResultId: d999A.entry.resultId,
        peerAssignmentId: prepB.assignmentId,
        peerResultId: d999B.entry.resultId,
        fields: ['sumAll'],
      },
    });
    assert.equal(cmpBoth999.passed, false);
    assert.equal(cmpBoth999.independentEvidence, false);
    assert.equal(cmpBoth999.code, 'UNCORROBORATED_COORDINATOR_TRANSCRIPTION');

    // B3: structuredOutput is 183 (host-corroborated) while summary says 999 -> structured fields pass, summaryVerified=false!
    const dB3 = await execTool(parent, 'org_manage', {
      action: 'record_deliverable',
      params: { assignmentId: prepA.assignmentId, goalVersion: 1, inputRef: 'orders_v1', inputMaterial: csv1, structuredOutput: { sumAll: 183, dup001: 100 }, summary: '总额 999（未核验摘要）' },
    });
    const cmpB3 = await execTool(parent, 'org_manage', {
      action: 'compare_deliverables',
      params: {
        primaryAssignmentId: prepA.assignmentId,
        primaryResultId: dB3.entry.resultId,
        peerAssignmentId: prepB.assignmentId,
        peerResultId: dGoodB.entry.resultId,
        fields: ['sumAll', 'dup001'],
      },
    });
    assert.equal(cmpB3.passed, true);
    assert.equal(cmpB3.summaryVerified, false);
    assert.equal(cmpB3.verifiedSummary, 'sumAll=183, dup001=100');
    const accB3 = await execTool(parent, 'org_manage', {
      action: 'accept_deliverable',
      params: {
        assignmentId: prepA.assignmentId,
        resultId: dB3.entry.resultId,
        passed: true,
        verificationType: 'independent_verification',
        verificationRef: cmpB3.verificationId,
        checkSummary: '结构化字段 sumAll=183, dup001=100 通过',
      },
    });
    assert.equal(accB3.ok, true);
    assert.equal(accB3.acceptance.summaryVerified, false);
    assert.equal(accB3.acceptance.verifiedSummary, 'sumAll=183, dup001=100');
    assert.equal(accB3.acceptance.coverage.scope, 'full');

    // D1: fabricated dissent source IDs flagged as unverified_source, real observed IDs flagged as verified_participant!
    const revFakeDissent = await execTool(parent, 'org_manage', {
      action: 'revise_org',
      params: {
        planId,
        expectedRevision: 1,
        changes: {
          addDissent: {
            id: 'dis_fake',
            authorRole: 'grp_exec',
            summary: '伪造来源异议',
            sourceSessionId: 'sess_does_not_exist',
            sourceRunId: 'run_does_not_exist',
            targetResultId: 'res_does_not_exist',
          },
        },
      },
    });
    assert.equal(revFakeDissent.ok, true);
    const fakeD = revFakeDissent.plan.dissents.find((d) => d.id === 'dis_fake');
    assert.equal(fakeD.provenanceStatus, 'unverified_source');
    assert.equal(fakeD.sourceVerified, false);
    assert.deepEqual(fakeD.unverifiedRefs, ['sourceSessionId', 'sourceRunId', 'targetResultId']);

    const revRealDissent = await execTool(parent, 'org_manage', {
      action: 'revise_org',
      params: {
        planId,
        expectedRevision: 2,
        changes: {
          addDissent: {
            id: 'dis_real',
            authorRole: 'grp_exec',
            summary: '真实子会话异议',
            sourceSessionId: boundB.childSessionId,
            sourceRunId: boundB.runIds[0],
            targetResultId: dB3.entry.resultId,
          },
        },
      },
    });
    const realD = revRealDissent.plan.dissents.find((d) => d.id === 'dis_real');
    assert.equal(realD.provenanceStatus, 'verified_participant');
    assert.equal(realD.sourceVerified, true);
  } finally {
    await cleanup();
  }
});

// =============================================================================
// 2. V1, V2, V4, V5 -> V3 + Complementary Unrelated-Task Preservation
// =============================================================================

test('RC4-2: Task/goal/conflict invalidation (V1, V2, V4, V5->V3) and unrelated-task preservation', async () => {
  const harness = createCollabHarness(async (req) => {
    const joined = extractUserText(req);
    const rows = parseOrdersCsv(joined);
    if (joined.includes('MODE:SUM_ALL')) {
      const sumAll = rows.reduce((a, r) => a + r.amt, 0);
      return { message: { role: 'assistant', content: [{ type: 'text', text: JSON.stringify({ sumAll }) }] }, stopReason: 'end_turn' };
    }
    const byId = {};
    for (const r of rows) byId[r.id] = (byId[r.id] ?? 0) + r.amt;
    return { message: { role: 'assistant', content: [{ type: 'text', text: JSON.stringify({ byId, sumAll: Object.values(byId).reduce((a, b) => a + b, 0) }) }] }, stopReason: 'end_turn' };
  });

  const { parent, endedPromise, execTool, cleanup } = await harness.boot();
  try {
    const csv1 = '001,60\n002,83\n001,40';
    const wait2 = endedPromise(2);
    const subA = await execTool(parent, 'subagent', { name: 'w-a', description: 'a', prompt: `MODE:SUM_ALL\n<material>\n${csv1}\n</material>` });
    const subB = await execTool(parent, 'subagent', { name: 'w-b', description: 'b', prompt: `MODE:GRP\n<material>\n${csv1}\n</material>` });
    await wait2;

    const sk = await execTool(parent, 'org_manage', {
      action: 'sketch_org',
      params: {
        schemaVersion: 2,
        goal: { objective: '保留全部行合计 183', constraints: ['保留全部行'], acceptance: ['独立核对一致'] },
        roles: [
          { id: 'r_a', duty: '求和 A' },
          { id: 'r_b', duty: '复核 B' },
        ],
        relations: [{ relationId: 'rel1', from: 'r_b', to: 'r_a', kind: 'reviews' }],
        tasks: [
          { id: 't_sum', owner: 'r_a', output: '全部行合计 183' },
          { id: 't_grp', owner: 'r_b', output: '分组复核 183' },
        ],
      },
    });
    const planId = sk.planId;
    await execTool(parent, 'org_manage', { action: 'activate_org', params: { planId } });
    const prepA = await execTool(parent, 'org_manage', { action: 'prepare_assignment', params: { planId, taskId: 't_sum' } });
    const prepB = await execTool(parent, 'org_manage', { action: 'prepare_assignment', params: { planId, taskId: 't_grp' } });
    const st0 = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    await execTool(parent, 'org_manage', { action: 'bind_assignment', params: { assignmentId: prepA.assignmentId, receiptRef: st0.unmatchedReceipts.find((r) => r.agentName === subA.name).receiptRef } });
    await execTool(parent, 'org_manage', { action: 'bind_assignment', params: { assignmentId: prepB.assignmentId, receiptRef: st0.unmatchedReceipts.find((r) => r.agentName === subB.name).receiptRef } });

    const dA = await execTool(parent, 'org_manage', { action: 'record_deliverable', params: { assignmentId: prepA.assignmentId, goalVersion: 1, inputRef: 'csv1', inputMaterial: csv1, structuredOutput: { sumAll: 183 }, summary: '183' } });
    const dB = await execTool(parent, 'org_manage', { action: 'record_deliverable', params: { assignmentId: prepB.assignmentId, goalVersion: 1, inputRef: 'csv1', inputMaterial: csv1, structuredOutput: { sumAll: 183 }, summary: '183' } });

    const cmpPass1 = await execTool(parent, 'org_manage', {
      action: 'compare_deliverables',
      params: { primaryAssignmentId: prepA.assignmentId, primaryResultId: dA.entry.resultId, peerAssignmentId: prepB.assignmentId, peerResultId: dB.entry.resultId, fields: ['sumAll'] },
    });
    assert.equal(cmpPass1.passed, true);
    const acc1 = await execTool(parent, 'org_manage', {
      action: 'accept_deliverable',
      params: { assignmentId: prepA.assignmentId, resultId: dA.entry.resultId, passed: true, verificationType: 'independent_verification', verificationRef: cmpPass1.verificationId, checkSummary: '183 通过' },
    });
    assert.equal(acc1.ok, true);

    // V1: substantive goal change reusing version=1 MUST be rejected!
    const v1Reject = await execTool(parent, 'org_manage', {
      action: 'revise_org',
      params: { planId, expectedRevision: 1, changes: { updateGoal: { objective: '只保留首行去重 143', version: 1 } } },
    });
    assert.equal(v1Reject.ok, false);
    assert.equal(v1Reject.code, 'GOAL_VERSION_MUST_INCREMENT');

    // Complementary control: adding an UNRELATED task MUST preserve existing t_sum acceptance!
    const revUnrelated = await execTool(parent, 'org_manage', {
      action: 'revise_org',
      params: { planId, expectedRevision: 1, changes: { addTasks: [{ id: 't_notes', owner: 'r_b', output: '附加说明' }] } },
    });
    assert.equal(revUnrelated.ok, true);
    const stAfterUnrelated = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    assert.equal(stAfterUnrelated.assignments.find((a) => a.assignmentId === prepA.assignmentId).accepted, true);

    // V5 -> V3: a newer failing comparison revokes acceptance; replaying cmpPass1 CANNOT restore it!
    const dBadPeer = await execTool(parent, 'org_manage', { action: 'record_deliverable', params: { assignmentId: prepB.assignmentId, goalVersion: 1, inputRef: 'csv1', structuredOutput: { sumAll: 999 }, summary: '999' } });
    const cmpConflict = await execTool(parent, 'org_manage', {
      action: 'compare_deliverables',
      params: { primaryAssignmentId: prepA.assignmentId, primaryResultId: dA.entry.resultId, peerAssignmentId: prepB.assignmentId, peerResultId: dBadPeer.entry.resultId, fields: ['sumAll'] },
    });
    assert.equal(cmpConflict.passed, false);
    const stAfterConflict = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    assert.equal(stAfterConflict.assignments.find((a) => a.assignmentId === prepA.assignmentId).accepted, false);

    const v3Replay = await execTool(parent, 'org_manage', {
      action: 'accept_deliverable',
      params: { assignmentId: prepA.assignmentId, resultId: dA.entry.resultId, passed: true, verificationType: 'independent_verification', verificationRef: cmpPass1.verificationId, checkSummary: '试图重放旧证明恢复验收' },
    });
    assert.equal(v3Replay.ok, false);
    assert.equal(v3Replay.code, 'VERIFICATION_SUPERSEDED_BY_CONFLICT');

    // Fresh comparison AFTER conflict restores acceptance cleanly
    const cmpFresh = await execTool(parent, 'org_manage', {
      action: 'compare_deliverables',
      params: { primaryAssignmentId: prepA.assignmentId, primaryResultId: dA.entry.resultId, peerAssignmentId: prepB.assignmentId, peerResultId: dB.entry.resultId, fields: ['sumAll'] },
    });
    assert.equal(cmpFresh.passed, true);
    const accRestored = await execTool(parent, 'org_manage', {
      action: 'accept_deliverable',
      params: { assignmentId: prepA.assignmentId, resultId: dA.entry.resultId, passed: true, verificationType: 'independent_verification', verificationRef: cmpFresh.verificationId, checkSummary: '冲突后新复核恢复' },
    });
    assert.equal(accRestored.ok, true);

    // V2: reassigning/updating t_sum owner & output invalidates old acceptance and blocks old proof!
    const revV2 = await execTool(parent, 'org_manage', {
      action: 'revise_org',
      params: { planId, expectedRevision: 2, changes: { updateTasks: [{ id: 't_sum', owner: 'r_b', output: '去重合计 143' }] } },
    });
    assert.equal(revV2.ok, true);
    const stAfterV2 = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    const asgnAAfterV2 = stAfterV2.assignments.find((a) => a.assignmentId === prepA.assignmentId);
    assert.equal(asgnAAfterV2.accepted, false);
    assert.equal(asgnAAfterV2.invalidationReason, 'STALE_TASK_REVISION');

    const accAfterV2 = await execTool(parent, 'org_manage', {
      action: 'accept_deliverable',
      params: { assignmentId: prepA.assignmentId, resultId: dA.entry.resultId, passed: true, verificationType: 'independent_verification', verificationRef: cmpFresh.verificationId, checkSummary: '改派后试图用旧证明' },
    });
    assert.equal(accAfterV2.ok, false);
    assert.equal(accAfterV2.code, 'STALE_TASK_REVISION');

    // V4: deleting t_sum blocks acceptance with TASK_REMOVED_FROM_PLAN
    const revV4 = await execTool(parent, 'org_manage', {
      action: 'revise_org',
      params: { planId, expectedRevision: 3, changes: { removeTasks: ['t_sum'] } },
    });
    assert.equal(revV4.ok, true);
    const accAfterV4 = await execTool(parent, 'org_manage', {
      action: 'accept_deliverable',
      params: { assignmentId: prepA.assignmentId, resultId: dA.entry.resultId, passed: true, verificationType: 'independent_verification', verificationRef: cmpFresh.verificationId, checkSummary: '删除任务后试图用旧证明' },
    });
    assert.equal(accAfterV4.ok, false);
    assert.equal(accAfterV4.code, 'TASK_REMOVED_FROM_PLAN');
    const stAfterV4 = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    const asgnAAfterV4 = stAfterV4.assignments.find((a) => a.assignmentId === prepA.assignmentId);
    assert.equal(asgnAAfterV4.taskActive, false);
    assert.equal(asgnAAfterV4.accepted, false);
    assert.equal(asgnAAfterV4.invalidationReason, 'TASK_REMOVED_FROM_PLAN');
  } finally {
    await cleanup();
  }
});

// =============================================================================
// 3. E1-E4 + C4, C5, C8 + Class-Domain Counterexample in Real DSH Host
// =============================================================================

test('RC4-3: Experience refutation enforces sample input comparability (E1/E2 vs C8), rejects failure-as-metric-refutation (E3/E4), and supports class-domain counterexamples', async () => {
  let flakyCall = 0;
  let errorCall = 0;
  const ctx = new Context();
  await mountAgentLoopTestDependencies(ctx, {});
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(gih, { workMode: 'guided' });
  const disposeFlaky = gih.registerLocalProvider(ctx, {
    name: 'rc4_flaky_count',
    domain: 'text',
    description: 'Deterministic 2-call provider returning 3 then 1 on identical input (C8).',
    parameters: { text: { type: 'string', required: true } },
    execute: async () => {
      flakyCall += 1;
      return { words_length: flakyCall === 1 ? 3 : 1 };
    },
  });
  const disposeErr = gih.registerLocalProvider(ctx, {
    name: 'rc4_error_count',
    domain: 'text',
    description: 'Returns 3 on first call, throws service error on second call with identical input (E4).',
    parameters: { text: { type: 'string', required: true } },
    execute: async () => {
      errorCall += 1;
      if (errorCall === 1) return { words_length: 3 };
      throw new Error('simulated upstream timeout');
    },
  });

  try {
    const h = await mountAgentLoopTestHarness(ctx);
    const agent = await h.create('gih-rc4-exp');
    let seq = 0;
    const execTool = async (name, args = {}, { allowError = false } = {}) => {
      const out = await ctx.tools.execute({
        agent,
        toolStep: ToolStep.capture(ctx.tools, agent),
        signal: AbortSignal.timeout(8000),
        calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: 'exp-' + (++seq) }],
      });
      const res = out.results[0].result;
      if (!allowError) assert.equal(res.isError, false, `${name} failed: ${JSON.stringify(res.error)}`);
      return allowError ? res : res.value;
    };

    // Activate gih_tokenize, rc4_flaky_count, rc4_error_count
    await execTool('org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize', 'rc4_flaky_count', 'rc4_error_count'] } });

    // Run gih_tokenize on "Red blue RED" -> 3 words
    const tok1 = await execTool('gih_tokenize', { input: { text: 'Red blue RED' } });
    assert.equal(tok1.words.length, 3);
    const pkt1 = await execTool('cap_inspect', { id: 'gih_tokenize', depth: 'learning' });
    const trRedBlue = pkt1.recent_factual_traces.at(-1).trace_id;

    // Record sample-scoped experience
    const expSample = await execTool('exp_record', {
      taskContext: 'exact sample tokenization',
      capabilityId: 'gih_tokenize',
      actionDescription: 'tokenize Red blue RED',
      observedResultDescription: '3 words',
      interpretationDescription: 'Exact input Red blue RED yields 3 words',
      claimSpec: { field: 'words_length', operator: 'eq', expected: 3, applicability: 'exact input Red blue RED' },
      traceIds: [trRedBlue],
    });
    assert.equal(expSample.ok, true);

    // Run gih_tokenize on DIFFERENT input "Red" -> 1 word
    const tok2 = await execTool('gih_tokenize', { input: { text: 'Red' } });
    assert.equal(tok2.words.length, 1);
    const pkt2 = await execTool('cap_inspect', { id: 'gih_tokenize', depth: 'learning' });
    const trRedOnly = pkt2.recent_factual_traces.at(-1).trace_id;

    // C4: swapping expected 3 -> 4 rejected
    const c4 = await execTool('org_manage', {
      action: 'refute_experience',
      params: { id: expSample.id, counterexampleTraceId: trRedOnly, conflictBasis: 'swap expected', independentCheck: { field: 'words_length', operator: 'eq', expected: 4 } },
    });
    assert.equal(c4.ok, false);
    assert.equal(c4.code, 'CLAIM_SPEC_MISMATCH');

    // C5: explicit different applicability -> scope_changed
    const c5 = await execTool('org_manage', {
      action: 'refute_experience',
      params: { id: expSample.id, counterexampleTraceId: trRedOnly, applicability: 'single word input', conflictBasis: 'different scope' },
    });
    assert.equal(c5.ok, true);
    assert.equal(c5.refuted, false);
    assert.equal(c5.code, 'APPLICABILITY_MISMATCH');

    // E1: different input "Red", applicability omitted -> INPUT_MISMATCH (NOT refuted!)
    const e1 = await execTool('org_manage', {
      action: 'refute_experience',
      params: { id: expSample.id, counterexampleTraceId: trRedOnly, conflictBasis: 'different input omitted applicability' },
    });
    assert.equal(e1.ok, true);
    assert.equal(e1.refuted, false);
    assert.equal(e1.downgradedTo, 'scope_changed');
    assert.equal(e1.code, 'INPUT_MISMATCH');

    // E2: different input "Red", copying verbatim applicability string -> STILL INPUT_MISMATCH (NOT refuted!)
    const e2 = await execTool('org_manage', {
      action: 'refute_experience',
      params: { id: expSample.id, counterexampleTraceId: trRedOnly, applicability: 'exact input Red blue RED', conflictBasis: 'copied old applicability' },
    });
    assert.equal(e2.ok, true);
    assert.equal(e2.refuted, false);
    assert.equal(e2.downgradedTo, 'scope_changed');
    assert.equal(e2.code, 'INPUT_MISMATCH');

    // C8: SAME input to local provider returns 3 then 1 -> REFUTED!
    const f1 = await execTool('rc4_flaky_count', { text: 'Red blue RED' });
    assert.equal(f1.words_length, 3);
    const fPkt1 = await execTool('cap_inspect', { id: 'rc4_flaky_count', depth: 'learning' });
    const fTr1 = fPkt1.recent_factual_traces.at(-1).trace_id;
    const expC8 = await execTool('exp_record', {
      taskContext: 'flaky same-input check',
      capabilityId: 'rc4_flaky_count',
      actionDescription: 'call rc4_flaky_count on Red blue RED',
      observedResultDescription: 'returned words_length=3',
      interpretationDescription: 'Red blue RED always yields 3',
      claimSpec: { field: 'words_length', operator: 'eq', expected: 3 },
      traceIds: [fTr1],
    });
    const f2 = await execTool('rc4_flaky_count', { text: 'Red blue RED' });
    assert.equal(f2.words_length, 1);
    const fPkt2 = await execTool('cap_inspect', { id: 'rc4_flaky_count', depth: 'learning' });
    const fTr2 = fPkt2.recent_factual_traces.at(-1).trace_id;
    const c8 = await execTool('org_manage', {
      action: 'refute_experience',
      params: { id: expC8.id, counterexampleTraceId: fTr2, conflictBasis: 'identical input returned 1 instead of 3' },
    });
    assert.equal(c8.ok, true);
    assert.equal(c8.refuted, true);
    assert.equal(c8.status, 'refuted');

    // E4: SAME input to DSH local tool succeeds with 3, then FAILS with error (no count) -> NOT refuted, downgraded to challenge!
    const err1 = await execTool('rc4_error_count', { text: 'Red blue RED' });
    assert.equal(err1.words_length, 3);
    const errPkt1 = await execTool('cap_inspect', { id: 'rc4_error_count', depth: 'learning' });
    const errTr1 = errPkt1.recent_factual_traces.at(-1).trace_id;
    const expE4 = await execTool('exp_record', {
      taskContext: 'error vs metric claim',
      capabilityId: 'rc4_error_count',
      actionDescription: 'call rc4_error_count on Red blue RED',
      observedResultDescription: 'returned words_length=3',
      interpretationDescription: 'Red blue RED yields 3 words',
      claimSpec: { field: 'words_length', operator: 'eq', expected: 3 },
      traceIds: [errTr1],
    });
    const err2 = await execTool('rc4_error_count', { text: 'Red blue RED' }, { allowError: true });
    assert.equal(err2.isError, true);
    const errPkt2 = await execTool('cap_inspect', { id: 'rc4_error_count', depth: 'learning' });
    const errTr2 = errPkt2.recent_factual_traces.at(-1).trace_id;
    const e4 = await execTool('org_manage', {
      action: 'refute_experience',
      params: { id: expE4.id, counterexampleTraceId: errTr2, conflictBasis: 'second call threw error' },
    });
    assert.equal(e4.ok, true);
    assert.equal(e4.refuted, false);
    assert.equal(e4.downgradedTo, 'challenge');
    assert.equal(e4.code, 'EXECUTION_FAILED_NO_METRIC_OBSERVATION');

    // E3: Direct SDK ExperienceStore trace failure on metric claim -> ALSO downgraded to challenge!
    const sdkStore = new gih.ExperienceStore();
    const sTr1 = sdkStore.recordTrace({ capabilityId: 'tok', version: '1.0.0', args: { text: 'Red blue RED' }, ok: true, resultSummary: { words_length: 3 } });
    const sExp = sdkStore.recordExperience({
      taskContext: 'sdk metric claim',
      capabilityId: 'tok',
      actionDescription: 'run tok on Red blue RED',
      observedResultDescription: 'words_length=3',
      interpretationDescription: 'count is 3',
      claimSpec: { field: 'words_length', operator: 'eq', expected: 3 },
      traceIds: [sTr1.trace_id],
    });
    const sTrFail = sdkStore.recordTrace({ capabilityId: 'tok', version: '1.0.0', args: { text: 'Red blue RED' }, ok: false, executionOk: false, executed: true, stage: 'execute', error: 'timeout' });
    const e3 = sdkStore.refuteExperience({ id: sExp.id, counterexampleTraceId: sTrFail.trace_id, conflictBasis: 'failed trace' });
    assert.equal(e3.ok, true);
    assert.equal(e3.refuted, false);
    assert.equal(e3.downgradedTo, 'challenge');
    assert.equal(e3.code, 'EXECUTION_FAILED_NO_METRIC_OBSERVATION');

    // Positive class-domain counterexample: scopeKind='class' allows different sample within declared domain to refute!
    const expClass = await execTool('exp_record', {
      taskContext: 'class-level tokenization claim',
      capabilityId: 'gih_tokenize',
      actionDescription: 'tokenize Red blue RED',
      observedResultDescription: 'returned 3 words',
      interpretationDescription: 'All non-empty inputs produce >= 2 words',
      claimSpec: { field: 'words_length', operator: 'gte', expected: 2, scopeKind: 'class', applicability: 'general_text' },
      traceIds: [trRedBlue],
    });
    const classRefute = await execTool('org_manage', {
      action: 'refute_experience',
      params: { id: expClass.id, counterexampleTraceId: trRedOnly, applicability: 'general_text', conflictBasis: 'single-word input in domain returned 1 < 2' },
    });
    assert.equal(classRefute.ok, true);
    assert.equal(classRefute.refuted, true);
    assert.equal(classRefute.status, 'refuted');
  } finally {
    disposeFlaky();
    disposeErr();
    await ctx.fiber.dispose();
  }
});

// =============================================================================
// 4. Workstream 3: Real Host Feedback Delivery & Response via DSH send_message
// =============================================================================

test('RC4-4: Real DSH host delivers peer feedback via send_message from B to A and observes A revising its deliverable', async () => {
  const feedbackLog = [];
  const harness = createCollabHarness(async (req) => {
    const joined = extractUserText(req);
    if (joined.includes('FEEDBACK_REVISION:')) {
      feedbackLog.push({ actor: 'worker-a', event: 'received_host_send_message_and_revised' });
      return {
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: JSON.stringify({ acknowledgedDissent: 'dis_dup_001', sumAll: 183, sumFirst: 143, status: 'clarified_both_totals' }) }],
        },
        stopReason: 'end_turn',
      };
    }
    if (joined.includes('PEER_REVIEW:')) {
      feedbackLog.push({ actor: 'worker-b', event: 'reviewed_target_result_and_raised_dissent' });
      return {
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: JSON.stringify({ dissentId: 'dis_dup_001', sumAll: 183, sumFirst: 143, issue: 'duplicate_001_rows' }) }],
        },
        stopReason: 'end_turn',
      };
    }
    feedbackLog.push({ actor: 'worker-a', event: 'initial_calculation' });
    return {
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: JSON.stringify({ sumAll: 183, dup001: 100 }) }],
      },
      stopReason: 'end_turn',
    };
  });

  const { parent, realEnds, endedPromise, execTool, cleanup } = await harness.boot();
  try {
    // 1) Worker A runs initial calculation
    const wait1 = endedPromise(1);
    const subA = await execTool(parent, 'subagent', { name: 'worker-a', description: 'calc', prompt: 'CALC:001,60;002,83;001,40' });
    await wait1;

    const sk = await execTool(parent, 'org_manage', {
      action: 'sketch_org',
      params: {
        schemaVersion: 2,
        goal: { objective: '同级互纠与真实意见送达验证' },
        roles: [
          { id: 'worker_a', duty: '主计算' },
          { id: 'worker_b', duty: '同级复核' },
        ],
        relations: [
          { relationId: 'peer_1', from: 'worker_b', to: 'worker_a', kind: 'reviews' },
          { relationId: 'peer_2', from: 'worker_a', to: 'worker_b', kind: 'reports_to' },
        ],
        tasks: [
          { id: 't_calc', owner: 'worker_a', output: '订单合计' },
          { id: 't_rev', owner: 'worker_b', output: '复核意见' },
        ],
      },
    });
    const planId = sk.planId;
    await execTool(parent, 'org_manage', { action: 'activate_org', params: { planId } });
    const prepA = await execTool(parent, 'org_manage', { action: 'prepare_assignment', params: { planId, taskId: 't_calc' } });
    const prepB = await execTool(parent, 'org_manage', { action: 'prepare_assignment', params: { planId, taskId: 't_rev' } });

    const st1 = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    const boundA = await execTool(parent, 'org_manage', { action: 'bind_assignment', params: { assignmentId: prepA.assignmentId, receiptRef: st1.unmatchedReceipts.find((r) => r.agentName === subA.name).receiptRef } });
    const delivA1 = await execTool(parent, 'org_manage', {
      action: 'record_deliverable',
      params: { assignmentId: prepA.assignmentId, goalVersion: 1, inputRef: 'orders_v1', structuredOutput: { sumAll: 183, dup001: 100 }, summary: 'sumAll=183' },
    });

    // 2) Worker B receives A's resultId via host subagent dispatch and produces structured critique
    const wait2 = endedPromise(2);
    const subB = await execTool(parent, 'subagent', {
      name: 'worker-b',
      description: 'review worker-a',
      prompt: `PEER_REVIEW:${delivA1.entry.resultId} hash=${delivA1.entry.contentHash} sumAll=183`,
    });
    await wait2;

    const st2 = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    const boundB = await execTool(parent, 'org_manage', { action: 'bind_assignment', params: { assignmentId: prepB.assignmentId, receiptRef: st2.unmatchedReceipts.find((r) => r.agentName === subB.name).receiptRef } });

    // 3) Deliver B's critique to A via REAL DSH `send_message` and wait for A's 2nd run response!
    const wait3 = endedPromise(3);
    const sent = await execTool(parent, 'send_message', {
      agent: subA.name,
      message: `FEEDBACK_REVISION: target=${delivA1.entry.resultId} dissent=dis_dup_001 请同时说明保留首行 143`,
    });
    assert.ok(sent.messageId, 'send_message must return a real DSH messageId');
    await wait3;

    // Verify host observed the send_message delivery & A's second run!
    assert.equal(realEnds.length, 3);
    assert.equal(realEnds[2].id, boundA.childSessionId, '3rd run must be Worker A responding to send_message');
    assert.ok(feedbackLog.some((e) => e.actor === 'worker-a' && e.event === 'received_host_send_message_and_revised'));

    // Record verified dissent with host delivery receipt linkage
    const revD = await execTool(parent, 'org_manage', {
      action: 'revise_org',
      params: {
        planId,
        expectedRevision: 1,
        changes: {
          addDissent: {
            id: 'dis_dup_001',
            authorRole: 'worker_b',
            summary: '编号 001 重复，需同时给出保留首行 143 与全部行 183',
            sourceSessionId: boundB.childSessionId,
            sourceRunId: boundB.runIds[0],
            targetResultId: delivA1.entry.resultId,
          },
        },
      },
    });
    assert.equal(revD.ok, true);
    const dis = revD.plan.dissents[0];
    assert.equal(dis.provenanceStatus, 'verified_participant');
    assert.equal(dis.sourceVerified, true);
    assert.ok(dis.deliveryReceiptRef, 'dissent must link to real host send_message delivery receipt');

    // Record A's revised deliverable backed by A's 2nd run
    const delivA2 = await execTool(parent, 'org_manage', {
      action: 'record_deliverable',
      params: {
        assignmentId: prepA.assignmentId,
        goalVersion: 1,
        inputRef: 'orders_v1',
        producerRunId: realEnds[2].runId,
        structuredOutput: { acknowledgedDissent: 'dis_dup_001', sumAll: 183, sumFirst: 143 },
        summary: '已响应 dis_dup_001：全部行 183，保留首行 143',
      },
    });
    assert.equal(delivA2.ok, true);
    assert.equal(delivA2.entry.hostCorroborated, true);

    const stFinal = await execTool(parent, 'org_manage', { action: 'org_status', params: { planId } });
    assert.equal(stFinal.messageDeliveries.length, 1);
    assert.equal(stFinal.messageDeliveries[0].targetAgentName, subA.name);
    assert.ok(stFinal.messageDeliveries[0].referencedIds.includes(delivA1.entry.resultId));
    assert.ok(stFinal.messageDeliveries[0].referencedIds.includes('dis_dup_001'));
  } finally {
    await cleanup();
  }
});

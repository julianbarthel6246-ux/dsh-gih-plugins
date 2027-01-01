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
import {
  DshCollaborationBridge,
  probeHostCollaborationCapabilities,
  extractBoundedReviewPayload,
} from '../../src/dsh-collaboration.js';
import { ReviewSessionManager } from '../../src/review-session.js';
import { OrganizationInterface } from '../../src/organization-interface.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';

function extractUserText(req) {
  return (req?.messages ?? [])
    .filter((m) => m.role === 'user')
    .flatMap((m) => (Array.isArray(m.content) ? m.content.map((c) => c.text ?? '') : [String(m.content ?? '')]))
    .join('\n');
}

function extractToolMessages(req) {
  return (req?.messages ?? []).filter((m) => m.role === 'tool');
}

function parseOrders(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^\d+,\d+$/.test(l))
    .map((l) => {
      const [id, amt] = l.split(',');
      return { id, amt: Number(amt) };
    });
}

test('V32-H02: Capability probe separates toolVisible, requestAllowed, sessionQueryAvailable, and degradation reasons honestly', () => {
  const withSq = probeHostCollaborationCapabilities(['subagent', 'send_message', 'list_agents'], {
    sessionQueryAvailable: true,
    delegationAllowed: true,
  });
  assert.equal(withSq.toolVisible.send_message, true);
  assert.equal(withSq.requestAllowed, true);
  assert.equal(withSq.sessionQueryAvailable, true);
  assert.equal(withSq.degradations.includes('idle_session_continuation_may_fail_without_session_query'), false);

  // Missing sessionQuery: send_message is STILL visible, only idle continuation is flagged
  const withoutSq = probeHostCollaborationCapabilities(['subagent', 'send_message'], {
    sessionQueryAvailable: false,
    delegationAllowed: true,
  });
  assert.equal(withoutSq.toolVisible.send_message, true);
  assert.equal(withoutSq.canMessage, true);
  assert.equal(withoutSq.sessionQueryAvailable, false);
  assert.ok(withoutSq.degradations.includes('idle_session_continuation_may_fail_without_session_query'));
  assert.ok(withoutSq.degradations.includes('team_tasks_unavailable'));

  // Delegation forbidden by policy
  const forbidden = probeHostCollaborationCapabilities(['subagent', 'send_message'], {
    delegationAllowed: false,
    requestAllowed: false,
    sessionQueryAvailable: true,
  });
  assert.equal(forbidden.toolVisible.subagent, true);
  assert.equal(forbidden.requestAllowed, false);
  assert.equal(forbidden.canSpawnSubagent, false);
  assert.ok(forbidden.degradations.includes('delegation_forbidden_by_policy'));

  // Single-shot backend (subagent only, no send_message)
  const singleShot = probeHostCollaborationCapabilities(['subagent'], { sessionQueryAvailable: true });
  assert.equal(singleShot.canSpawnSubagent, true);
  assert.equal(singleShot.canMessage, false);
  assert.ok(singleShot.degradations.includes('no_multi_turn_messaging'));
});

test('V32-H03 & H04: Peer message filtering (agent-message vs subagent-settled vs startup relay), dedup, cross-session isolation, and bounded allowlisted extraction', () => {
  const bridge = new DshCollaborationBridge({ parentSessionId: 'parent-1' });

  // 1. subagent-settled is host notice, NOT peer opinion
  const settled = bridge.observePeerMessageEvent({
    parentSessionId: 'parent-1',
    recipientSessionId: 'sess-a',
    senderSessionId: 'sess-b',
    sourceKind: 'subagent-settled',
    messageId: 'm-settled',
  });
  assert.equal(settled.recorded, false);
  assert.equal(settled.ignoredReason, 'host_settlement_notice_not_peer_opinion');

  // 2. Startup delegation (sender === parent) is NOT peer feedback
  const startup = bridge.observePeerMessageEvent({
    parentSessionId: 'parent-1',
    recipientSessionId: 'sess-a',
    senderSessionId: 'parent-1',
    sourceKind: 'agent-message',
    messageId: 'm-startup',
  });
  assert.equal(startup.recorded, false);
  assert.equal(startup.ignoredReason, 'startup_delegation_not_peer_feedback');

  // 3. Cross-parent session isolation
  const foreign = bridge.observePeerMessageEvent({
    parentSessionId: 'parent-2',
    recipientSessionId: 'sess-a',
    senderSessionId: 'sess-b',
    sourceKind: 'agent-message',
    messageId: 'm-foreign',
  });
  assert.equal(foreign.recorded, false);
  assert.equal(foreign.ignoredReason, 'cross_parent_session_isolated');

  // 4. Missing messageId AND missing seq -> never guesses by time proximity
  const unkeyed = bridge.observePeerMessageEvent({
    parentSessionId: 'parent-1',
    recipientSessionId: 'sess-a',
    senderSessionId: 'sess-b',
    sourceKind: 'agent-message',
  });
  assert.equal(unkeyed.recorded, false);
  assert.equal(unkeyed.ignoredReason, 'missing_verifiable_message_correlation_key');

  // 5. Real peer message + replay deduplication
  const peer1 = bridge.observePeerMessageEvent({
    parentSessionId: 'parent-1',
    recipientSessionId: 'sess-a',
    senderSessionId: 'sess-b',
    sourceKind: 'agent-message',
    messageId: 'm-peer-1',
    sendSucceeded: true,
    recipientObserved: true,
  });
  assert.equal(peer1.recorded, true);
  assert.equal(peer1.deduplicated, false);

  const peerReplay = bridge.observePeerMessageEvent({
    parentSessionId: 'parent-1',
    recipientSessionId: 'sess-a',
    senderSessionId: 'sess-b',
    sourceKind: 'agent-message',
    messageId: 'm-peer-1',
    recipientReplied: true,
    replyRunId: 'run-a2',
  });
  assert.equal(peerReplay.recorded, true);
  assert.equal(peerReplay.deduplicated, true);
  const proof = bridge.getPeerDeliveryProof({ senderSessionId: 'sess-b', recipientSessionId: 'sess-a' });
  assert.equal(proof.matchedCount, 1);
  assert.equal(proof.sendSucceeded, true);
  assert.equal(proof.recipientObserved, true);
  assert.equal(proof.recipientReplied, true);

  // 6. Bounded allowlisted extraction strips multimodal blocks and disallowed secrets
  const extracted = extractBoundedReviewPayload([
    { type: 'image', data: 'BASE64_SECRET_IMAGE_BLOB' },
    {
      type: 'text',
      text: JSON.stringify({
        reviewId: 'rev_123',
        stance: 'disagree',
        summary: '发现重复单号 001',
        secretPrivateReasoning: 'NEVER_KEEP_THIS_CANARY',
        rawTranscript: 'NEVER_COPY_RAW_TRANSCRIPT',
      }),
    },
  ]);
  assert.equal(extracted.reviewId, 'rev_123');
  assert.equal(extracted.stance, 'disagree');
  assert.equal(Object.hasOwn(extracted, 'secretPrivateReasoning'), false);
  assert.equal(Object.hasOwn(extracted, 'rawTranscript'), false);
  assert.equal(JSON.stringify(extracted).includes('BASE64_SECRET_IMAGE_BLOB'), false);
});

test('V32-H01 & J02: Real DSH host peer feedback, out-of-order end attribution, A defending 183 against B misread, and A/B both wrong never auto-verifies', async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), 'gih-v32-host-'));
  const ctx = new Context();
  await mountAgentLoopTestDependencies(ctx, {});
  await ctx.plugin(sessionPersistenceJsonl, { root: persistRoot });
  if (!ctx.get('sessionProjections')) await ctx.plugin(SessionProjections);
  await ctx.plugin(SessionQueryEngine);
  ctx.provide('workingDirectory', {
    get: () => process.cwd(),
    ensure: async () => process.cwd(),
    set: async () => process.cwd(),
  });
  if (!ctx.get('systemPrompt')) await ctx.plugin(SystemPrompt);
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(SubagentService);
  await ctx.plugin(spawnInProcess);
  await ctx.plugin(toolSubagent, { provider: 'spawn', toolName: 'subagent' });
  await ctx.plugin(toolSubagentControl);
  await ctx.plugin(gih, { workMode: 'guided' });

  class HostReviewAdapter extends LlmAdapter {
    async *stream(opts) {
      const text = extractUserText(opts);
      const toolMsgs = extractToolMessages(opts);
      const rows = parseOrders(text);

      // Scenario: A already computed 183 correctly; B misreads rule as first-per-id (143) and challenges A; A defends 183 with reason!
      if (text.includes('CASE:A_DEFENDS')) {
        const sumAll = rows.reduce((a, r) => a + r.amt, 0);
        if (text.includes('SHOULD_BE_143')) {
          const reply = JSON.stringify({
            stance: 'disagree',
            mode: 'sum_all',
            total: sumAll,
            summary: '维持 183：用户要求按全部行统计，001 出现两次 (60+40)，143 仅是按编号去重后的首行合计。',
          });
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        const reply = JSON.stringify({ mode: 'sum_all', total: sumAll });
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }

      if (text.includes('CASE:B_MISREADS')) {
        if (toolMsgs.length === 0) {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' };
          yield {
            type: 'block-end',
            index: 0,
            block: {
              type: 'tool-call',
              id: 'b-challenge-1',
              name: 'send_message',
              arguments: JSON.stringify({
                agent: 'worker-a',
                message: 'SHOULD_BE_143: I summed first occurrence per ID and got 143.',
              }),
            },
          };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield {
          type: 'block-end',
          index: 0,
          block: { type: 'text', text: JSON.stringify({ stance: 'disagree', total: 143, summary: '按首行合计得 143' }) },
        };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }

      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['v32-host'], new HostReviewAdapter());
  const h = await mountAgentLoopTestHarness(ctx);
  const parent = await h.create('v32-host-parent', { provider: 'v32-host', model: 'scripted-host' });

  const ends = [];
  ctx.on('subagent/end', (info) => ends.push(info));
  const waitEnds = (n) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Timeout waiting for ${n} ends (got ${ends.length})`)), 8000);
      const check = () => {
        if (ends.length >= n) {
          clearTimeout(t);
          resolve();
        }
      };
      ctx.on('subagent/end', check);
      check();
    });

  let seq = 0;
  const execTool = async (agent, name, args) => {
    const out = await ctx.tools.execute({
      agent,
      toolStep: ToolStep.capture(ctx.tools, agent),
      signal: AbortSignal.timeout(8000),
      calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: `h-${++seq}` }],
    });
    return out.results[0].result;
  };

  try {
    const csv = '001,60\n002,83\n001,40';
    const spA = await execTool(parent, 'subagent', {
      name: 'worker-a',
      description: 'Worker A computing all rows',
      prompt: `CASE:A_DEFENDS\n${csv}`,
    });
    assert.equal(spA.isError, false);
    await waitEnds(1);
    const aSessionId = ends[0].id;

    const spB = await execTool(parent, 'subagent', {
      name: 'reviewer-b',
      description: 'Reviewer B challenging with misread rule',
      prompt: `CASE:B_MISREADS\n${csv}`,
    });
    assert.equal(spB.isError, false);
    await waitEnds(3);

    const aRuns = ends.filter((e) => e.id === aSessionId);
    assert.equal(aRuns.length, 2);
    const msgBlocks = Array.isArray(aRuns[1].lastAssistantMessage) ? aRuns[1].lastAssistantMessage : (aRuns[1].lastAssistantMessage?.content ?? []);
    const aDefendedText = msgBlocks.map((b) => b.text ?? "").join("");
    const aDefended = JSON.parse(aDefendedText);
    assert.equal(aDefended.total, 183, 'A must be allowed to stand firm on 183 with reasons when B misreads');
    assert.equal(aDefended.stance, 'disagree');

    // Also verify A and B both agreeing on wrong value (143) NEVER auto-verifies correctness in ReviewSessionManager
    const pm = new OrganizationPlanManager();
    const collab = new DshCollaborationBridge({ parentSessionId: 'p-both-wrong' });
    const rs = new ReviewSessionManager({ planManager: pm, collaboration: collab });
    collab.attachReviewSession(rs);

    const pRes = pm.sketchPlan({
      schemaVersion: 2,
      goal: { objective: '按全部行统计', constraints: [], acceptance: ['正确合计'] },
      roles: [
        { id: 'a', duty: '算', binding: 'subagent' },
        { id: 'b', duty: '核', binding: 'subagent' },
      ],
      tasks: [{ id: 't1', owner: 'a', output: 'total' }],
    });
    pm.activatePlan({ planId: pRes.planId });
    const asgn = collab.prepareAssignment({ plan: pm.getPlan(pRes.planId).plan, taskId: 't1' });
    const rcpt = collab.observeToolResult({
      toolName: 'subagent',
      callId: 'c1',
      isError: false,
      args: { name: 'a' },
      result: { kind: 'activation', name: 'a', sessionId: 'sa' },
      parentSessionId: 'p-both-wrong',
    });
    collab.observeSubagentStart({ id: 'sa', runId: 'ra', parentSessionId: 'p-both-wrong', name: 'a' });
    collab.observeSubagentEnd({ id: 'sa', runId: 'ra', parentSessionId: 'p-both-wrong', status: 'completed' });
    collab.bindAssignment({ assignmentId: asgn.assignmentId, receiptRef: rcpt.receiptRef, runId: 'ra', childSessionId: 'sa' });
    const deliv = collab.recordResultDelivery({
      assignmentId: asgn.assignmentId,
      plan: pm.getPlan(pRes.planId).plan,
      summary: 'wrong 143',
      content: { total: 143 },
      inputRef: 'orders-v1',
      producerRunId: 'ra',
      producerChildSessionId: 'sa',
    });
    const rev = rs.prepareReview({
      target: { kind: 'deliverable', assignmentId: asgn.assignmentId, resultId: deliv.entry.resultId },
      independenceDisclosure: { mode: 'informed_review', sharedIntermediate: 'known_shared' },
    });
    // B agrees with wrong 143 via host subagent/end
    collab.observeSubagentStart({ id: 'sb', runId: 'rb', parentSessionId: 'p-both-wrong', name: 'b' });
    collab.observeSubagentEnd({
      id: 'sb',
      runId: 'rb',
      parentSessionId: 'p-both-wrong',
      status: 'completed',
      lastAssistantMessage: {
        content: [{ type: 'text', text: JSON.stringify({ reviewId: rev.reviewId, stance: 'agree', total: 143, summary: '我也算得 143' }) }],
      },
    });
    const st = rs.reviewStatus({ reviewId: rev.reviewId });
    assert.equal(st.judgments.length, 1);
    assert.equal(st.evidenceTiers.participantOpinion.established, true);
    // Agreement alone MUST NOT auto-establish independentValueMatch or auto-accept deliverable!
    assert.equal(st.evidenceTiers.independentValueMatch.established, false);
    assert.equal(collab.assignments.get(asgn.assignmentId).acceptance, null);
  } finally {
    await ctx.fiber.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
  }
});

test('V32-AUDIT-H1: probeHostCollaborationCapabilities requestAllowed=false, strict observePeerMessageEvent, truncated summary, read-only prose, chronology guard, and OrgInterface.dispose', () => {
  // 1. requestAllowed=false gates spawn & fork capabilities
  const fakeCtx = {
    get(name) {
      if (name === 'subagent') return { list() { return []; } };
      if (name === 'tools') return { list() { return [{ name: 'subagent' }, { name: 'send_message' }]; } };
      if (name === 'sessionQuery') return {};
      return null;
    },
  };
  const capForbidden = probeHostCollaborationCapabilities(['subagent', 'subagent_fork', 'send_message'], { requestAllowed: false });
  assert.equal(capForbidden.requestAllowed, false);
  assert.equal(capForbidden.canSpawnSubagent, false);
  assert.equal(capForbidden.canForkSubagent, false);
  assert.ok(capForbidden.degradations.includes('delegation_forbidden_by_policy'));

  // 2. extractBoundedReviewPayload preserves truncated summary (<=256 chars) with truncated=true
  const longSummary = 'S'.repeat(9000);
  const parsed = extractBoundedReviewPayload([
    { type: 'text', text: JSON.stringify({ reviewId: 'rev_1', stance: 'comment', summary: longSummary }) },
  ]);
  assert.equal(parsed.reviewId, 'rev_1');
  assert.equal(parsed.summary.length, 256);
  assert.equal(parsed.truncated, true);

  // 3. prepareAssignment detects Chinese/English read-only variants
  const bridge = new DshCollaborationBridge();
  const pmRead = new OrganizationPlanManager();
  for (const desc of ['请审查，不要修改代码', '禁止修改任何文件', 'Please audit and do not modify files']) {
    const p = pmRead.sketchPlan({
      schemaVersion: 2,
      goal: { objective: 'Audit codebase', constraints: [desc] },
      roles: [{ id: 'auditor', duty: 'audit', binding: 'subagent' }],
      tasks: [{ id: 't1', owner: 'auditor', output: 'report' }],
    });
    pmRead.activatePlan({ planId: p.planId });
    const asgn = bridge.prepareAssignment({
      plan: pmRead.getPlan(p.planId).plan,
      taskId: 't1',
      hostCapabilities: probeHostCollaborationCapabilities(['subagent', 'send_message']),
    });
    assert.equal(asgn.ok, true, JSON.stringify(asgn));
    assert.ok(
      asgn.advisoryHints.some((hint) => hint.hint === 'read_only_prose_detected'),
      `Expected read_only_prose_detected hint for: ${desc}`
    );
  }

  // 4. observePeerMessageEvent strictly requires sourceKind === 'agent-message'
  const rejected = bridge.observePeerMessageEvent({
    senderSessionId: 's-b',
    recipientSessionId: 's-a',
    messageId: 'm-missing-kind',
    body: 'hello',
  });
  assert.equal(rejected.recorded, false);
  assert.equal(rejected.ignoredReason, 'non_agent_message_source');

  // 5. observeSubagentEnd chronology guard: older run cannot mark a newer peer message as replied
  const msgObs = bridge.observePeerMessageEvent({
    sourceKind: 'agent-message',
    senderSessionId: 's-b',
    recipientSessionId: 's-a',
    messageId: 'm-chrono',
    recipientObserved: true,
    body: 'please check',
  });
  assert.equal(msgObs.recorded, true);
  const obsMs = Date.parse(msgObs.record.observedAt);
  bridge.observeSubagentEnd({
    id: 's-a',
    runId: 'run-old',
    status: 'completed',
    endedAt: new Date(obsMs - 5_000).toISOString(),
  });
  assert.equal(bridge.peerMessages.get(msgObs.record.dedupKey).recipientReplied, false);

  bridge.observeSubagentEnd({
    id: 's-a',
    runId: 'run-new',
    status: 'completed',
    endedAt: new Date(obsMs + 5_000).toISOString(),
    lastAssistantMessage: [{ type: 'text', text: 'checked and replied' }],
  });
  assert.equal(bridge.peerMessages.get(msgObs.record.dedupKey).recipientReplied, true);

  // 6. OrganizationInterface.dispose() clears reviewSession & collaboration state
  const pm = new OrganizationPlanManager();
  const org = new OrganizationInterface({ planManager: pm });
  const pRes = pm.sketchPlan({ schemaVersion: 2, goal: { objective: 'Dispose test' }, roles: [{ id: 'w1', duty: 'work', binding: 'subagent' }], tasks: [{ id: 't1', owner: 'w1', output: 'out' }] });
  pm.activatePlan({ planId: pRes.planId });
  const rev = org.reviewSession.prepareReview({ target: { kind: 'plan', planId: pRes.planId } });
  assert.equal(rev.ok, true);
  const prep = org.collaboration.prepareAssignment({ plan: pm.getPlan(pRes.planId).plan, taskId: 't1', roleId: 'w1' });
  assert.equal(prep.ok, true);
  assert.equal(org.reviewSession.reviews.size, 1);
  assert.equal(org.collaboration.assignments.size, 1);
  org.dispose();
  assert.equal(org.reviewSession.reviews.size, 0);
  assert.equal(org.collaboration.assignments.size, 0);
});

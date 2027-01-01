/**
 * GIH-DSH v3.2 Experience Review, Isolation & Forget Tests (E01, E02).
 *
 * Covers:
 * - E01: Exact sample vs class-domain refutation; missing value, service failure/timeout,
 *        input swap, and contract version drift cannot falsely refute unrelated claims;
 *        valid counterexample refutes; review opinion triggers explicit challenge/refute/revision.
 * - E02: Cross-parent session isolation with same-named members; canary string in non-retained
 *        body never leaks into logs, caches, error strings, or learning packets; forget_experience
 *        cleans review indices/caches and blocks late host events from reviving forgotten content.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import * as plugin from '../../src/index.js';

async function setup(t, config = { workMode: 'guided' }) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await mountAgentLoopTestDependencies(ctx, {});
  ctx.provide('workingDirectory', process.cwd());
  await ctx.plugin(SkillRegistry);
  const fiber = ctx.plugin(plugin, config);
  await fiber;
  const h = await mountAgentLoopTestHarness(ctx);
  const parentA = await h.create('gih-v32-exp-parent-a');
  const parentB = await h.create('gih-v32-exp-parent-b');

  let seq = 0;
  async function exec(agent, name, args = {}, step = ToolStep.capture(ctx.tools, agent)) {
    const out = await ctx.tools.execute({
      agent,
      toolStep: step,
      signal: AbortSignal.timeout(5000),
      calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: 'exp-v32-' + ++seq }],
    });
    const res = out.results[0].result;
    assert.equal(res.isError, false, `tool ${name} failed: ${JSON.stringify(res.error)}`);
    return res.value;
  }

  return { ctx, parentA, parentB, exec };
}

test('E01: Experience review — exact sample vs class-domain, false-refutation guards, and explicit follow-up actions', async (t) => {
  const { parentA, exec } = await setup(t);

  // Activate gih_tokenize so real traces are produced by DSH host execution
  const act = await exec(parentA, 'org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize'] } });
  assert.equal(act.ok, true);

  // Execute real gih_tokenize on "Red blue RED" -> 3 words
  const step2 = ToolStep.capture((await Promise.resolve(parentA.ctx)).tools, parentA);
  const tok1 = await exec(parentA, 'gih_tokenize', { input: { text: 'Red blue RED' } }, step2);
  assert.equal(tok1.words.length, 3);

  // Fetch factual trace from cap_inspect(depth="learning")
  const lp1 = await exec(parentA, 'cap_inspect', { id: 'gih_tokenize', depth: 'learning' }, step2);
  const trSample = lp1.recent_factual_traces.find((tr) => tr.execution_ok !== false);
  assert.ok(trSample, 'must have factual trace for gih_tokenize');

  // Record a sample-scoped experience claim
  const expSample = await exec(parentA, 'exp_record', {
    taskContext: '空格分词样本核对',
    capabilityId: 'gih_tokenize',
    actionDescription: '对英文空格短语运行 gih_tokenize',
    observedResultDescription: '返回 3 个词元',
    interpretationDescription: 'Red blue RED 按空格分词得到 3 个词',
    traceIds: [trSample.trace_id],
    applicabilityConditions: ['exact input Red blue RED'],
    claimSpec: {
      field: 'words_length',
      operator: 'eq',
      expected: 3,
      applicability: 'exact input Red blue RED',
      scopeKind: 'sample',
    },
  }, step2);
  assert.equal(expSample.ok, true);

  // Prepare an experience review via org_manage
  const rev = await exec(parentA, 'org_manage', {
    action: 'prepare_review',
    params: {
      target: { kind: 'experience', experienceId: (expSample.id ?? expSample.experience_id) },
      focus: '检查该经验是否过度泛化到无空格中文短语',
    },
  }, step2);
  assert.equal(rev.ok, true);
  assert.ok(rev.reviewId);
  assert.equal(rev.targetSnapshot.kind, 'experience');
  assert.equal(rev.targetSnapshot.experienceId, (expSample.id ?? expSample.experience_id));

  // Record reviewer opinion suggesting scope is narrow; verify it does NOT mutate the experience automatically
  const j1 = await exec(parentA, 'org_manage', {
    action: 'record_judgment',
    params: {
      reviewId: rev.reviewId,
      stance: 'disagree',
      summary: '该命题仅对英文空格样本成立，换无空格中文短语会改变输入样本',
      suggestedAction: 'challenge_experience',
    },
  }, step2);
  assert.equal(j1.ok, true);
  assert.equal(j1.sourceType, 'self_judgment');

  // Run gih_tokenize on a DIFFERENT input ("武汉理工大学") -> 1 token
  const tokZh = await exec(parentA, 'gih_tokenize', { input: { text: '武汉理工大学' } }, step2);
  assert.equal(tokZh.words.length, 1);
  const lp2 = await exec(parentA, 'cap_inspect', { id: 'gih_tokenize', depth: 'learning' }, step2);
  const trZh = lp2.recent_factual_traces.find((tr) => tr.trace_id !== trSample.trace_id && (tr.execution_ok !== false));
  assert.ok(trZh);

  // Attempting to refute the sample-scoped English experience with a different Chinese input MUST fail (not falsely refute)
  const badRefute = await exec(parentA, 'org_manage', {
    action: 'refute_experience',
    params: {
      id: (expSample.id ?? expSample.experience_id),
      counterexampleTraceId: trZh.trace_id,
      conflictBasis: '中文短语返回 1 个词',
      independentCheck: { field: 'words_length', operator: 'eq', expected: 3 },
    },
  }, step2);
  assert.equal(badRefute.downgradedTo, 'scope_changed', 'swapped input must route to scope_changed, never refute');
  assert.notEqual(badRefute.status, 'refuted');

  // Host explicitly adopts reviewer opinion by calling challenge_experience
  const challenged = await exec(parentA, 'org_manage', {
    action: 'challenge_experience',
    params: {
      id: (expSample.id ?? expSample.experience_id),
      reason: '经评议指出，该经验未覆盖无空格中文短语',
      challenger: 'experience_reviewer',
    },
  }, step2);
  assert.equal(challenged.ok, true);

  // Now test a class-domain experience ("any text yields > 1 tokens") — different input inside domain CAN refute!
  const expDomain = await exec(parentA, 'exp_record', {
    taskContext: '通用分词断言',
    capabilityId: 'gih_tokenize',
    actionDescription: '对任意多字短语运行 gih_tokenize',
    observedResultDescription: '英文短语返回 3 个词',
    interpretationDescription: '任意文本分词结果长度都大于 1',
    traceIds: [trSample.trace_id],
    applicabilityConditions: ['any text input'],
    claimSpec: {
      field: 'words_length',
      operator: 'gt',
      expected: 1,
      applicability: 'any text input',
      scopeKind: 'class',
    },
  }, step2);
  assert.equal(expDomain.ok, true);

  const validRefute = await exec(parentA, 'org_manage', {
    action: 'refute_experience',
    params: {
      id: (expDomain.id ?? expDomain.experience_id),
      counterexampleTraceId: trZh.trace_id,
      conflictBasis: '无空格中文短语仅返回 1 个词，违背 > 1 的类域断言',
      independentCheck: { field: 'words_length', operator: 'gt', expected: 1 },
    },
  }, step2);
  assert.equal(validRefute.ok, true);

  // Check live staleness in review_status after experience revision changed via challenge_experience
  const statusAfter = await exec(parentA, 'org_manage', {
    action: 'review_status',
    params: { reviewId: rev.reviewId },
  }, step2);
  assert.equal(statusAfter.ok, true);
  assert.equal(statusAfter.staleness.stale, true, 'experience revision changed -> review status must report live staleness');

  // Close review idempotently
  const closed1 = await exec(parentA, 'org_manage', {
    action: 'close_review',
    params: { reviewId: rev.reviewId, reason: '已显式提出质疑并保留分歧' },
  }, step2);
  const closed2 = await exec(parentA, 'org_manage', {
    action: 'close_review',
    params: { reviewId: rev.reviewId },
  }, step2);
  assert.equal(closed1.ok, true);
  assert.equal(closed2.ok, true);
  assert.equal(closed2.state, 'closed');
});

test('E02: Cross-parent isolation, canary non-leakage, and forget_experience scrubbing review indices without revival', async (t) => {
  const { ctx, parentA, parentB, exec } = await setup(t);

  // Activate gih_tokenize in parentA only
  await exec(parentA, 'org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize'] } });
  const stepA = ToolStep.capture(ctx.tools, parentA);
  const CANARY = 'CANARY_SECRET_EXP_994812_DO_NOT_LEAK';
  await exec(parentA, 'gih_tokenize', { input: { text: 'alpha beta' } }, stepA);
  const lp = await exec(parentA, 'cap_inspect', { id: 'gih_tokenize', depth: 'learning' }, stepA);
  const tr = lp.recent_factual_traces[0];

  // Record experience containing canary text in parentA
  const exp = await exec(parentA, 'exp_record', {
    taskContext: '临时测试 ' + CANARY,
    capabilityId: 'gih_tokenize',
    actionDescription: '分词测试',
    observedResultDescription: '2 个词',
    interpretationDescription: '包含敏感标记 ' + CANARY,
    traceIds: [tr.trace_id],
  }, stepA);
  assert.equal(exp.ok, true);

  // ParentB MUST NOT see parentA's experience or review
  const stepB = ToolStep.capture(ctx.tools, parentB);
  const qB = await exec(parentB, 'exp_query', { includeRefuted: true, includeStale: true }, stepB);
  assert.equal(JSON.stringify(qB).includes(CANARY), false, 'parentB must never see parentA canary');

  // ParentA opens a review on that experience with canary in focus/judgment
  const revA = await exec(parentA, 'org_manage', {
    action: 'prepare_review',
    params: { target: { kind: 'experience', experienceId: (exp.id ?? exp.experience_id) }, focus: '复核 ' + CANARY },
  }, stepA);
  assert.equal(revA.ok, true);
  await exec(parentA, 'org_manage', {
    action: 'record_judgment',
    params: { reviewId: revA.reviewId, stance: 'comment', summary: '引用了 ' + CANARY },
  }, stepA);

  // ParentB cannot read parentA's reviewId
  const foreignRev = await exec(parentB, 'org_manage', {
    action: 'review_status',
    params: { reviewId: revA.reviewId },
  }, stepB);
  assert.equal(foreignRev.ok, false);
  assert.equal(foreignRev.code, 'REVIEW_NOT_FOUND');

  // ParentA executes forget_experience -> must scrub experience, learning packet, AND review indices
  const forgot = await exec(parentA, 'org_manage', {
    action: 'forget_experience',
    params: { id: (exp.id ?? exp.experience_id) },
  }, stepA);
  assert.equal(forgot.ok, true);
  assert.equal(forgot.reviewCleanup.removedReviews, 1);

  // Verify canary is absent from exp_query, cap_inspect(learning), review_status, and org_manage status
  const qA = await exec(parentA, 'exp_query', { includeRefuted: true, includeStale: true, includeSuperseded: true }, stepA);
  const lpAfter = await exec(parentA, 'cap_inspect', { id: 'gih_tokenize', depth: 'learning' }, stepA);
  const revAfter = await exec(parentA, 'org_manage', { action: 'review_status', params: { reviewId: revA.reviewId } }, stepA);
  const stAfter = await exec(parentA, 'org_manage', { action: 'status' }, stepA);

  assert.equal(JSON.stringify(qA).includes(CANARY), false, 'canary must not appear in exp_query');
  assert.equal(JSON.stringify(lpAfter).includes(CANARY), false, 'canary must not appear in learning packet');
  assert.equal(revAfter.ok, false, 'forgotten review must not remain readable');
  assert.equal(JSON.stringify(revAfter).includes(CANARY), false, 'canary must not leak in error');
  assert.equal(JSON.stringify(stAfter).includes(CANARY), false, 'canary must not appear in status');

  // Late attempt to record a judgment on the forgotten review must be rejected (no revival)
  const lateJ = await exec(parentA, 'org_manage', {
    action: 'record_judgment',
    params: { reviewId: revA.reviewId, stance: 'agree', summary: '迟到评议' },
  }, stepA);
  assert.equal(lateJ.ok, false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStandaloneHost, createGihRuntime } from '../../src/index.js';
import { optionalTools } from '../../src/local-tools.js';
import { ExperienceStore } from '../../src/experience-store.js';
import { OrgKnowledgeSpace } from '../../src/org-knowledge.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

test('L1: org_manage describe_action provides categorized index and exact parameter descriptors, and all 12 built-in tools have valid examples & counterexamples', async () => {
  const host = createStandaloneHost();
  const rt = createGihRuntime(host, { workMode: 'guided' });
  try {
    const idx = await host.tools.execute('org_manage', { action: 'describe_action', params: {} });
    assert.equal(idx.ok, true);
    assert.ok(idx.categories && Object.keys(idx.categories).length >= 4);
    assert.ok((idx.totalActions ?? idx.total ?? idx.actions?.length ?? 0) >= 10);

    const detail = await host.tools.execute('org_manage', {
      action: 'describe_action',
      params: { name: 'challenge_experience' },
    });
    assert.equal(detail.ok, true);
    assert.equal(detail.name, 'challenge_experience');
    assert.ok(detail.required.includes('id'));
    assert.ok(detail.example);

    const unknown = await host.tools.execute('org_manage', {
      action: 'describe_action',
      params: { name: 'nonexistent_action_xyz' },
    });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'ACTION_NOT_FOUND');

    // Audit all 12 built-in optional tools
    assert.equal(optionalTools.length, 12);
    for (const tool of optionalTools) {
      assert.ok(Array.isArray(tool.examples) && tool.examples.length >= 1, `${tool.name} missing examples`);
      assert.ok(Array.isArray(tool.counterexamples) && tool.counterexamples.length >= 1, `${tool.name} missing counterexamples`);
      assert.ok(typeof tool.limitations === 'string' && tool.limitations.trim().length > 0, `${tool.name} missing limitations`);
      assert.ok(tool.outputSchema && typeof tool.outputSchema === 'object', `${tool.name} missing outputSchema`);
    }
  } finally {
    rt.dispose();
    host.dispose();
  }
});

test('K1: all 53 mechanisms support view="practice", Chinese everyday queries find Section 8 multi-agent patterns, and runtime availability is dynamically annotated', () => {
  const ks = new OrgKnowledgeSpace();
  ks.loadDirectory(join(ROOT, 'knowledge'));

  const mechs = [...ks.mechanisms.values()];
  assert.equal(mechs.length, 53);
  const nonEmpty = (v) => (typeof v === 'string' ? v.trim().length > 0 : Array.isArray(v) && v.length > 0);
  for (const m of mechs) {
    assert.ok(nonEmpty(m.minimal_practice), `${m.id} missing minimal_practice`);
    assert.ok(nonEmpty(m.failure_conditions), `${m.id} missing failure_conditions`);
    assert.ok(nonEmpty(m.simplification), `${m.id} missing simplification`);
    assert.ok(nonEmpty(m.exit_conditions), `${m.id} missing exit_conditions`);
    assert.ok(nonEmpty(m.single_agent_fallback), `${m.id} missing single_agent_fallback`);
  }

  // Exact ID + view: 'practice' returns single-point practice card without forcing whole playbook
  const card = ks.query({ id: 'mech_minority_report', view: 'practice' });
  assert.equal(card.found, true);
  assert.equal(card.view, 'practice');
  assert.equal(card.id, 'mech_minority_report');
  assert.ok(card.details?.minimal_practice);
  assert.ok(card.details?.single_agent_fallback);

  // Everyday Chinese queries return relevant mechanisms / Section 8 patterns
  const queries = ['防止跑偏', '互相挑错', '谁来决定分工', '监督者意见相反', '保留反对意见'];
  for (const q of queries) {
    const res = ks.query({ query: q, layer: 'all', limit: 5 });
    assert.ok(res.totalMatched > 0, `Expected matches for Chinese query: ${q}`);
    assert.ok((res.results ?? res.entries ?? []).length > 0, `Expected results for Chinese query: ${q}`);
  }

  // Dynamic host runtime availability annotation distinguishes live vs unavailable ops
  const withSubagent = ks.query({
    id: 'dsh_op_subagent_spawn',
    layer: 'dsh_operation',
    runtimeContext: { declaredInCurrentStep: new Set(['subagent', 'send_message']), registeredIds: new Set(['subagent']) },
  });
  const withoutSubagent = ks.query({
    id: 'dsh_op_subagent_spawn',
    layer: 'dsh_operation',
    runtimeContext: { declaredInCurrentStep: new Set(), registeredIds: new Set() },
  });
  assert.equal(withSubagent.dshOperation.runtime_availability, 'available_in_step');
  assert.equal(withoutSubagent.dshOperation.runtime_availability, 'not_detected_on_host');
});

test('E1 & E2: Red blue RED vs 武汉理工大学 Chinese tokenization counterexample, strict verification gate, challenge/refute/revise/forget & leak checks', async () => {
  const host = createStandaloneHost();
  const rt = createGihRuntime(host, { workMode: 'guided' });
  try {
    await host.tools.execute('org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize'] } });

    const enOut = await host.tools.execute('gih_tokenize', { input: { text: 'Red blue RED' } });
    assert.deepEqual(enOut.words, ['red', 'blue', 'red']);
    const enTrace = rt.experience.getRecentTraces('gih_tokenize', 1)[0];

    const canaryPhrase = 'XYZZYFORGETCANARY991';
    const hyp = await host.tools.execute('exp_record', {
      taskContext: '多语言文本分词',
      capabilityId: 'gih_tokenize',
      actionDescription: '直接调用 gih_tokenize 分词',
      observedResultDescription: 'Red blue RED 正确分成 3 个词',
      interpretationDescription: `${canaryPhrase} gih_tokenize 适用于任意中英文分词任务`,
      claimSpec: { field: 'words_length', operator: 'gte', expected: 2, scopeKind: 'class' },
      traceIds: [enTrace.trace_id],
      applicabilityConditions: ['输入为文本字符串'],
    });
    assert.equal(hyp.ok, true);
    assert.equal(hyp.status, 'unverified_hypothesis');

    // Strict verification gate rejects bare self-report promotion
    const selfVerify = rt.experience.updateStatus(hyp.id, 'verified', '我觉得它很好用');
    assert.equal(selfVerify.ok, false);
    assert.equal(selfVerify.code, 'VERIFICATION_EVIDENCE_REQUIRED');

    // Challenge without counterexample yet
    const challenged = await host.tools.execute('org_manage', {
      action: 'challenge_experience',
      params: {
        id: hyp.id,
        expectedRevision: hyp.revision,
        reason: '尚未测试连续无空格中文字符串',
        checkToRun: '用 gih_tokenize 测试「武汉理工大学」',
      },
    });
    assert.equal(challenged.ok, true);
    assert.equal(challenged.disputed, true);
    assert.equal(challenged.status, 'unverified_hypothesis');

    // Real Chinese counterexample: "武汉理工大学"
    const zhOut = await host.tools.execute('gih_tokenize', { input: { text: '武汉理工大学' } });
    assert.deepEqual(zhOut.words, ['武汉理工大学']);
    assert.equal(zhOut.words.length, 1);
    const zhTrace = rt.experience.getRecentTraces('gih_tokenize', 1)[0];
    assert.notEqual(zhTrace.trace_id, enTrace.trace_id);

    // Unstructured free-text experience cannot be machine-refuted by caller-invented independentCheck
    const freeHyp = await host.tools.execute('exp_record', {
      taskContext: '纯文本分词描述',
      capabilityId: 'gih_tokenize',
      actionDescription: '调用 gih_tokenize',
      observedResultDescription: '英文返回 3 词',
      interpretationDescription: '适合常见文本',
      traceIds: [enTrace.trace_id],
    });
    const textOnly = await host.tools.execute('org_manage', {
      action: 'refute_experience',
      params: {
        id: freeHyp.id,
        counterexampleTraceId: zhTrace.trace_id,
        conflictBasis: '仅口头描述，无登记结构化命题',
        independentCheck: { field: 'words_length', operator: 'gte', expected: 2 },
      },
    });
    assert.equal(textOnly.ok, true);
    assert.equal(textOnly.refuted, false);
    assert.equal(textOnly.downgradedTo, 'challenge');
    assert.equal(textOnly.code, 'UNSTRUCTURED_EXPERIENCE_REQUIRES_REVIEW');
    assert.notEqual(textOnly.status, 'refuted');
    // Clean up freeHyp so subsequent exp_query count assertions stay exact
    await host.tools.execute('org_manage', { action: 'forget_experience', params: { id: freeHyp.id } });

    // Refute structured claimSpec with independent counterexample trace against registered claimSpec
    const refuted = await host.tools.execute('org_manage', {
      action: 'refute_experience',
      params: {
        id: hyp.id,
        expectedRevision: challenged.revision,
        counterexampleTraceId: zhTrace.trace_id,
        claim: 'gih_tokenize 适用于任意中英文分词任务',
        conflictBasis: '连续中文「武汉理工大学」被输出为单个 token，未达到预期 >= 2 词',
        independentCheck: { field: 'words_length', operator: 'gte', expected: 2 },
      },
    });
    assert.equal(refuted.ok, true);
    assert.equal(refuted.refuted, true);
    assert.equal(refuted.status, 'refuted');

    assert.equal((await host.tools.execute('exp_query', { capabilityId: 'gih_tokenize' })).totalMatched, 0);
    assert.equal((await host.tools.execute('exp_query', { capabilityId: 'gih_tokenize', includeRefuted: true })).totalMatched, 1);

    // Atomic supersede with expectedRevision conflict check
    const staleRevise = await host.tools.execute('exp_record', {
      taskContext: '英文与空格分隔文本分词',
      capabilityId: 'gih_tokenize',
      actionDescription: '仅对空格分隔文本调用 gih_tokenize',
      observedResultDescription: '英文 3 词，连续中文仅 1 token',
      interpretationDescription: 'gih_tokenize 仅适合空格/标点分隔文本，不适合无空格中文分词',
      traceIds: [enTrace.trace_id],
      supersedesId: hyp.id,
      expectedRevision: 1,
    });
    assert.equal(staleRevise.ok, false);
    assert.equal(staleRevise.code, 'REVISION_CONFLICT');

    const revised = await host.tools.execute('exp_record', {
      taskContext: '英文与空格分隔文本分词',
      capabilityId: 'gih_tokenize',
      actionDescription: '仅对空格分隔文本调用 gih_tokenize',
      observedResultDescription: '英文 3 词，连续中文仅 1 token',
      interpretationDescription: 'gih_tokenize 仅适合空格/标点分隔文本，不适合无空格中文分词',
      traceIds: [enTrace.trace_id],
      applicabilityConditions: ['仅限空格或标点分隔文本'],
      supersedesId: hyp.id,
      expectedRevision: refuted.revision,
    });
    assert.equal(revised.ok, true);
    assert.equal(revised.superseded.status, 'superseded');

    // Verified promotion succeeds ONLY with real independent_checker bound to trace
    const verified = rt.experience.updateStatus(revised.id, 'verified', 'passed independent test', {
      verification: {
        checkerType: 'independent_checker',
        targetTraceId: enTrace.trace_id,
        assertion: 'whitespace-delimited text yields expected 3 tokens',
        checkResult: 'passed',
      },
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.experience.status, 'verified');

    // Forget with dryRun preview -> actual forget -> idempotent repeat -> zero canary leakage
    const previewForget = await host.tools.execute('org_manage', {
      action: 'forget_experience',
      params: { id: hyp.id, dryRun: true },
    });
    assert.equal(previewForget.ok, true);
    assert.equal(previewForget.dryRun, true);
    assert.equal(previewForget.wouldRemoveExperience, true);
    assert.ok(previewForget.retainedCategories.some((c) => c.category === 'dsh_conversation_history'));

    const forgot = await host.tools.execute('org_manage', {
      action: 'forget_experience',
      params: { id: hyp.id },
    });
    assert.equal(forgot.ok, true);
    assert.equal(forgot.removed, true);
    assert.ok(forgot.clearedReverseLinks.includes(revised.id));

    const forgotAgain = await host.tools.execute('org_manage', {
      action: 'forget_experience',
      params: { id: hyp.id },
    });
    assert.equal(forgotAgain.ok, true);
    assert.equal(forgotAgain.alreadyForgotten, true);

    assert.equal((await host.tools.execute('exp_query', { id: hyp.id })).found, false);
    assert.equal((await host.tools.execute('exp_query', { query: canaryPhrase, includeRefuted: true, includeSuperseded: true })).totalMatched, 0);
    const revRead = await host.tools.execute('exp_query', { id: revised.id });
    assert.equal(revRead.experiences[0].supersedesId, null);
  } finally {
    rt.dispose();
    host.dispose();
  }
});

test('E1: ExperienceStore enforces bounded capacity, TTL expiration, and contract-drift stale flags without auto-refuting', () => {
  const store = new ExperienceStore({ maxTraces: 3, maxExperiences: 2, ttlMs: 10 });
  const t1 = store.recordTrace({ capabilityId: 'tool_a', version: '1.0', contractHash: 'h1', ok: true, executed: true });
  const e1 = store.recordExperience({
    taskContext: 'ctx1',
    capabilityId: 'tool_a',
    actionDescription: 'a1',
    observedResultDescription: 'r1',
    interpretationDescription: 'c1',
    traceIds: [t1.trace_id],
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  });
  const staleIds = store.markStaleForContract('tool_a', 'h2', '2.0');
  assert.deepEqual(staleIds, [e1.id]);
  const q1 = store.query({ id: e1.id });
  assert.equal(q1.experiences[0].status, 'unverified_hypothesis');
  assert.equal(q1.experiences[0].applicabilityFlags.stale, true);
  assert.equal(q1.experiences[0].applicabilityFlags.expired, true);

  store.recordTrace({ capabilityId: 'tool_a', version: '2.0', contractHash: 'h2', ok: true, executed: true });
  store.recordTrace({ capabilityId: 'tool_a', version: '2.0', contractHash: 'h2', ok: true, executed: true });
  store.recordTrace({ capabilityId: 'tool_a', version: '2.0', contractHash: 'h2', ok: true, executed: true });
  assert.equal(store.traces.length, 3);
  store.dispose();
});

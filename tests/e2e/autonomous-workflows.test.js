import test from 'node:test';
import assert from 'node:assert/strict';

import { createStandaloneHost, createGihRuntime } from '../../src/index.js';

test('E2E: Scripted standalone organization lifecycle (discover -> create -> composite -> blackboard -> fanout -> crossVerify -> rollback)', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx, { allowTrustedLocalScripts: true, guardMode: 'exploratory', maxActiveTools: 10 });

  assert.equal(runtime.mountedMetaTools.length, 9);

  // 1. Discover & inspect capabilities + consult org knowledge
  const disc = await ctx.tools.execute('cap_discover', { query: 'obsidian notion knowledge', limit: 3 });
  assert.ok(disc.capabilities.length > 0);

  const kb = await ctx.tools.execute('org_knowledge_query', { query: '黑板 协作 stigmergy', limit: 3 });
  assert.ok(kb.entries.length > 0);

  // 2. Snapshot initial topology
  const snap0 = await ctx.tools.execute('org_manage', { action: 'snapshot' });
  assert.equal(snap0.ok, true);

  // 3. Create ephemeral script + composite tool pipeline
  const stepA = await ctx.tools.execute('cap_create', {
    kind: 'ephemeral_script',
    name: 'tokenize_words',
    purpose: '将英文句子拆分为小写词数组',
    code: 'return { words: String(input.text || "").toLowerCase().split(/\\s+/).filter(Boolean) };',
    tests: [{ input: { text: 'Hello World' }, expected: { words: ['hello', 'world'] } }],
  });
  assert.equal(stepA.ok, true);
  assert.equal(stepA.effectiveOnStep, 1);

  const stepB = await ctx.tools.execute('cap_create', {
    kind: 'ephemeral_script',
    name: 'count_unique',
    purpose: '统计词数组中的去重词数',
    code: 'const w = input.words || []; return { total: w.length, unique: new Set(w).size };',
    tests: [{ input: { words: ['a', 'b', 'a'] }, expected: { total: 3, unique: 2 } }],
  });
  assert.equal(stepB.ok, true);

  const pipeline = await ctx.tools.execute('cap_create', {
    kind: 'composite_tool',
    name: 'text_vocab_pipeline',
    purpose: '端到端词频统计流水线',
    steps: [
      { tool: 'tokenize_words', inputKey: 'input', outputKey: 'tok' },
      { tool: 'count_unique', fromKey: 'tok', inputKey: 'input', outputKey: 'counts' },
    ],
  });
  assert.equal(pipeline.ok, true);

  const out = await ctx.tools.execute('text_vocab_pipeline', {
    input: { text: 'Open world open capabilities' },
  });
  assert.deepEqual(out.outputs.counts, { total: 4, unique: 3 });

  // 4. Draft skill & persistent plugin proposal
  const skillDraft = await ctx.tools.execute('cap_create', {
    kind: 'skill_draft',
    name: 'vocab-inspector',
    description: '统计文本词汇覆盖率。',
  });
  assert.equal(skillDraft.ok, true);
  assert.match(skillDraft.markdown, /^---\nname: vocab-inspector/);

  const proposal = await ctx.tools.execute('cap_create', {
    kind: 'plugin_proposal',
    name: 'vocab-kit',
    purpose: '持久化词汇工具',
    code: 'export const name = "vocab-kit";',
  });
  assert.equal(proposal.ok, true);
  assert.equal(proposal.proposal.requires_human_approval, true);

  // 5. Shared CAS blackboard + parallel fan-out + cold-start cross-verification
  const w1 = await ctx.tools.execute('org_manage', {
    action: 'blackboard_write',
    params: { key: 'job:1', value: { step: 'analyze' }, owner: 'main' },
  });
  assert.equal(w1.ok, true);

  const c1 = await ctx.tools.execute('org_manage', {
    action: 'blackboard_claim',
    params: { key: 'job:1', owner: 'worker-1' },
  });
  assert.equal(c1.ok, true);

  const c2 = await ctx.tools.execute('org_manage', {
    action: 'blackboard_claim',
    params: { key: 'job:1', owner: 'worker-2' },
  });
  assert.equal(c2.ok, false);
  assert.equal(c2.conflict, true);

  const fan = await runtime.orchestrator.parallelFanout({
    tasks: [
      { id: 't1', role: 'a', run: async () => 10 },
      { id: 't2', role: 'b', run: async () => 20 },
    ],
  });
  assert.equal(fan.ok, true);
  assert.equal(fan.succeeded, 2);

  const cv = await runtime.orchestrator.crossVerify({
    originalTask: '求和校验',
    candidateOutput: 30,
    verifier: async ({ isolatedColdStart, candidateOutput }) => ({
      isolatedColdStart,
      valid: candidateOutput === 30,
    }),
  });
  assert.equal(cv.ok, true);
  assert.equal(cv.verdict.valid, true);

  // 6. Add topology node, inspect diff, then rollback topology
  await ctx.tools.execute('org_manage', {
    action: 'add_node',
    params: { id: 'node-worker-1', kind: 'subagent', role: 'analyst', depth: 1 },
  });
  await ctx.tools.execute('org_manage', {
    action: 'connect',
    params: { from: 'main', to: 'node-worker-1', relation: 'delegates' },
  });

  const diff = await ctx.tools.execute('org_manage', {
    action: 'diff',
    params: { snapshot_id: snap0.snapshot.snapshot_id },
  });
  assert.equal(diff.node_count_delta, 1);
  assert.equal(diff.edge_count_delta, 1);

  const rb = await ctx.tools.execute('org_manage', {
    action: 'rollback_topology',
    params: { snapshot_id: snap0.snapshot.snapshot_id },
  });
  assert.equal(rb.ok, true);
  assert.match(rb.warning, /现实世界副作用/);

  const statusAfter = await ctx.tools.execute('org_manage', { action: 'status' });
  assert.equal(statusAfter.nodeCount, 0);
  assert.equal(statusAfter.edgeCount, 0);

  // 7. Context management + dual-layer experience recording & querying
  await ctx.tools.execute('ctx_manage', {
    action: 'mem_set',
    params: { key: 'goal', value: 'vocab pipeline', pinned: true },
  });
  const mem = await ctx.tools.execute('ctx_manage', {
    action: 'mem_get',
    params: { key: 'goal' },
  });
  assert.equal(mem.value, 'vocab pipeline');

  const exp = await ctx.tools.execute('exp_record', {
    taskContext: '文本词汇统计流水线',
    capabilityId: 'text_vocab_pipeline',
    traceIds: runtime.experience.getRecentTraces('text_vocab_pipeline', 1).map(t => t.trace_id),
    actionDescription: '组合两个沙箱临时工具',
    observedResultDescription: '准确输出 total=4, unique=3',
    interpretationDescription: '轻量纯计算流水线适合使用 ephemeral + composite',
  });
  assert.equal(exp.interpretation.status, 'unverified_hypothesis');

  const expFound = await ctx.tools.execute('exp_query', { query: '词汇统计' });
  assert.equal(expFound.totalMatched, 1);

  runtime.dispose();
});

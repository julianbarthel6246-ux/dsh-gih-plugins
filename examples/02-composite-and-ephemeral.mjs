/**
 * Demo 02: Controlled Capability Creation (ephemeral_script, composite_tool, skill_draft, plugin_proposal)
 */

import assert from 'node:assert/strict';
import { createStandaloneHost, createGihRuntime } from '../src/index.js';

const ctx = createStandaloneHost();
const runtime = createGihRuntime(ctx, { allowTrustedLocalScripts: true, guardMode: 'exploratory' });

try {
  // 1. Create an isolated VM ephemeral script with self-tests
  const eph = await ctx.tools.execute('cap_create', {
    kind: 'ephemeral_script',
    name: 'csv_row_stats',
    purpose: '统计数值数组的均值与极值',
    code: `
      const nums = Array.isArray(input.values) ? input.values : [];
      if (nums.length === 0) return { count: 0, mean: 0, min: null, max: null };
      const sum = nums.reduce((a, b) => a + b, 0);
      return {
        count: nums.length,
        mean: Number((sum / nums.length).toFixed(2)),
        min: Math.min(...nums),
        max: Math.max(...nums),
      };
    `,
    tests: [
      { input: { values: [10, 20, 30] }, expected: { count: 3, mean: 20, min: 10, max: 30 } },
      { input: { values: [] }, expected: { count: 0, mean: 0, min: null, max: null } },
    ],
  });
  assert.equal(eph.ok, true, `ephemeral_script failed: ${eph.error}`);
  console.log('=== [Demo 02] Ephemeral Script Created ===');
  console.log({ ok: eph.ok, name: eph.name, testsPassed: eph.testsPassed, trust_tier: eph.trust_tier });

  // 2. Create a second ephemeral helper and chain them into a composite_tool
  const helper = await ctx.tools.execute('cap_create', {
    kind: 'ephemeral_script',
    name: 'format_summary_line',
    purpose: '将统计对象格式化为简洁中文摘要',
    code: `
      const s = input.stats || {};
      return { summary: '样本数=' + s.count + ', 均值=' + s.mean + ', 区间=[' + s.min + ', ' + s.max + ']' };
    `,
    tests: [{ input: { stats: { count: 2, mean: 5, min: 2, max: 8 } }, expected: { summary: '样本数=2, 均值=5, 区间=[2, 8]' } }],
  });
  assert.equal(helper.ok, true, `format_summary_line failed: ${helper.error}`);

  const comp = await ctx.tools.execute('cap_create', {
    kind: 'composite_tool',
    name: 'stats_and_summarize',
    purpose: '先计算数组统计再生成中文摘要',
    steps: [
      { tool: 'csv_row_stats', inputKey: 'input', outputKey: 'stats' },
      { tool: 'format_summary_line', fromKey: 'stats', inputKey: 'stats', outputKey: 'formatted' },
    ],
  });
  assert.equal(comp.ok, true, `composite_tool failed: ${comp.error}`);
  console.log('\n=== Composite Pipeline Created ===');
  console.log({ ok: comp.ok, name: comp.name, dependencies: comp.dependencies });

  const pipeOut = await ctx.tools.execute('stats_and_summarize', {
    input: { values: [4, 8, 15, 16, 23, 42] },
  });
  console.log('Composite output:', pipeOut.outputs.formatted);

  // 3. Draft a valid DSH SKILL.md
  const skill = await ctx.tools.execute('cap_create', {
    kind: 'skill_draft',
    name: 'quick-numeric-audit',
    description: '快速审计 CSV/JSON 数值列的分布与异常值。',
    whenToUse: '当任务需要快速查看本地数值样本分布时',
    instructions: '# Quick Numeric Audit\n\n使用统计脚本检验样本量与极值，再决定是否启动深度分析。',
  });
  assert.equal(skill.ok, true, 'skill_draft failed');
  console.log('\n=== DSH Skill Draft ===');
  console.log({ ok: skill.ok, relativePath: skill.relativePath });

  // 4. Propose a persistent DSH bundle (requires human approval; never silently mutates host config)
  const proposal = await ctx.tools.execute('cap_create', {
    kind: 'plugin_proposal',
    name: 'numeric-audit-kit',
    purpose: '将数值审计工具沉淀为持久化 DSH 插件包',
    code: 'export const name = "dsh-gih-numeric-audit-kit";',
  });
  assert.equal(proposal.ok, true, 'plugin_proposal failed');
  console.log('\n=== Persistent Plugin Proposal ===');
  console.log({
    ok: proposal.ok,
    proposal_id: proposal.proposal.proposal_id,
    requires_human_approval: proposal.proposal.requires_human_approval,
  });
} finally {
  runtime.dispose();
}

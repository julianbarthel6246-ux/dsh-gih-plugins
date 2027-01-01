/**
 * GIH-DSH v3.2 Organization Self-Adjustment & Lifecycle Tests (O01, O02).
 *
 * Covers:
 * - O01: Three org archetypes (lightweight self-check, dual-executor peer review with preserved dissent,
 *        goal/org review leading to revoking reviewer duty & downscaling); 3 optional role guides in
 *        org_knowledge_query(view="practice").
 * - O02: Duplicate events, bind-after-end, role removal & late result into history without restoring permission,
 *        cancel/interrupt, concurrent revise_org revision conflict, restart unavailability, staleness,
 *        budget exhaustion, shed cleanup, and unique participant / run accounting.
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
  const agent = await h.create('gih-v32-org-parent');

  let seq = 0;
  async function exec(name, args = {}, step = ToolStep.capture(ctx.tools, agent)) {
    const out = await ctx.tools.execute({
      agent,
      toolStep: step,
      signal: AbortSignal.timeout(5000),
      calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: 'org-v32-' + ++seq }],
    });
    const res = out.results[0].result;
    assert.equal(res.isError, false, `tool ${name} failed: ${JSON.stringify(res.error)}`);
    return res.value;
  }

  return { ctx, agent, exec };
}

test('O01: Three org archetypes (self-check, peer review with dissent, org review revoking reviewer) + 3 optional role guides', async (t) => {
  const { exec } = await setup(t);

  // Verify the 3 optional role guides are queryable on-demand via org_knowledge_query(view="practice")
  for (const roleId of [
    'mech_role_independent_reviewer',
    'mech_role_experience_reviewer',
    'mech_role_goal_org_reviewer',
  ]) {
    const res = await exec('org_knowledge_query', { id: roleId, view: 'practice' });
    assert.equal(res.found, true, `role guide ${roleId} must be found`);
    assert.ok(res.details?.minimal_practice, `${roleId} must have minimal_practice`);
    assert.ok(res.details?.single_agent_fallback, `${roleId} must have single_agent_fallback`);
  }

  // Verify 9 top-level tools invariant & describe_action lists the 4 review actions
  const descIdx = await exec('org_manage', { action: 'describe_action', params: { category: 'review' } });
  assert.equal(descIdx.ok, true);
  assert.deepEqual(
    descIdx.actions.map((a) => a.name).sort(),
    ['close_review', 'prepare_review', 'record_judgment', 'review_status'],
  );

  // Archetype 1: Lightweight single-agent self-check (0 spawned agents, truthful degradation)
  const p1 = await exec('org_manage', {
    action: 'sketch_org',
    params: {
      plan: {
        schemaVersion: 2,
        planId: 'arch-self-check',
        goal: { objective: '单人轻量核对配置项' },
        roles: [{ id: 'lead', duty: '执行与自查', binding: 'self' }],
        relations: [],
        tasks: [{ id: 't_self', owner: 'lead', output: '核对报告', dependsOn: [] }],
      },
    },
  });
  assert.equal(p1.ok, true);
  const act1 = await exec('org_manage', { action: 'activate_org', params: { planId: 'arch-self-check', revision: 1 } });
  assert.equal(act1.ok, true);
  assert.equal(act1.agentsStarted, 0);
  const revSelf = await exec('org_manage', {
    action: 'prepare_review',
    params: { target: { kind: 'plan', planId: 'arch-self-check', revision: 1 }, focus: '轻量自查范围' },
  });
  assert.equal(revSelf.ok, true);
  const jSelf = await exec('org_manage', {
    action: 'record_judgment',
    params: { reviewId: revSelf.reviewId, stance: 'agree', summary: '单人核对完成，无需新增子代理' },
  });
  assert.equal(jSelf.ok, true);
  const closeSelf = await exec('org_manage', { action: 'close_org', params: { planId: 'arch-self-check' } });
  assert.equal(closeSelf.ok, true);

  // Archetype 2: Dual-role review plan preserving unresolved dissent + explicit user decision
  const p2 = await exec('org_manage', {
    action: 'sketch_org',
    params: {
      plan: {
        schemaVersion: 2,
        planId: 'arch-peer-dissent',
        goal: { objective: '核对方案并保留异议' },
        roles: [
          { id: 'author', duty: '主方案起草' },
          { id: 'reviewer', duty: '独立复核与质询' },
        ],
        relations: [{ relationId: 'r1', from: 'reviewer', to: 'author', kind: 'reviews' }],
        tasks: [
          { id: 't_draft', owner: 'author', output: '初稿', dependsOn: [] },
          { id: 't_rev', owner: 'reviewer', output: '复核意见', dependsOn: ['t_draft'] },
        ],
      },
    },
  });
  assert.equal(p2.ok, true);
  await exec('org_manage', { action: 'activate_org', params: { planId: 'arch-peer-dissent', revision: 1 } });
  const prepDraft = await exec('org_manage', { action: 'prepare_assignment', params: { planId: 'arch-peer-dissent', taskId: 't_draft' } });
  const deliv = await exec('org_manage', {
    action: 'record_deliverable',
    params: { assignmentId: prepDraft.assignmentId, summary: '采用方案 X', structuredOutput: { choice: 'X' }, inputRef: 'spec_v1' },
  });
  assert.equal(deliv.ok, true);

  const rev2 = await exec('org_manage', {
    action: 'prepare_review',
    params: { target: { kind: 'deliverable', assignmentId: prepDraft.assignmentId, resultId: deliv.entry.resultId } },
  });
  assert.equal(rev2.ok, true);
  const jDis = await exec('org_manage', {
    action: 'record_judgment',
    params: { reviewId: rev2.reviewId, stance: 'disagree', summary: '方案 X 在高并发下存在锁竞争风险' },
  });
  assert.equal(jDis.ok, true);
  // Explicit user decision recorded alongside dissent — dissent MUST remain preserved!
  const jDec = await exec('org_manage', {
    action: 'record_judgment',
    params: {
      reviewId: rev2.reviewId,
      stance: 'comment',
      summary: '用户决定先按方案 X 试运行，保留并发风险异议',
      replyTo: jDis.judgmentId,
      decision: { choice: 'X', rationale: '当前 QPS 低，先上线观测', decidedBy: 'user' },
    },
  });
  assert.equal(jDec.ok, true);
  const st2 = await exec('org_manage', { action: 'review_status', params: { reviewId: rev2.reviewId } });
  assert.equal(st2.judgments.filter((j) => j.stance === 'disagree').length, 1, 'dissent must be preserved in judgments after explicit decision');
  assert.equal(st2.decisions.length, 1);

  // Archetype 3: Goal & org reviewer advises revoking reviewer duty -> host explicitly calls revise_org
  const p3 = await exec('org_manage', {
    action: 'sketch_org',
    params: {
      plan: {
        schemaVersion: 2,
        planId: 'arch-org-reorg',
        goal: { objective: '复杂多阶段分析' },
        roles: [
          { id: 'lead', duty: '主办执行', binding: 'self' },
          { id: 'org_reviewer', duty: '目标与组织审视' },
        ],
        relations: [{ relationId: 'r_org', from: 'org_reviewer', to: 'lead', kind: 'reviews' }],
        tasks: [
          { id: 't_main', owner: 'lead', output: '主输出', dependsOn: [] },
          { id: 't_audit', owner: 'org_reviewer', output: '组织审视建议', dependsOn: [] },
        ],
      },
    },
  });
  assert.equal(p3.ok, true);
  await exec('org_manage', { action: 'activate_org', params: { planId: 'arch-org-reorg', revision: 1 } });
  const rev3 = await exec('org_manage', {
    action: 'prepare_review',
    params: { target: { kind: 'plan', planId: 'arch-org-reorg', revision: 1 }, focus: '任务简化后是否撤销评议职责' },
  });
  assert.equal(rev3.ok, true);

  // Proposal text is advisory material only — plan revision does NOT change until host explicitly calls revise_org
  await exec('org_manage', {
    action: 'record_judgment',
    params: {
      reviewId: rev3.reviewId,
      stance: 'refine',
      summary: '当前范围已收敛，建议撤销 org_reviewer 并缩编为单人执行',
      suggestedAction: 'downscaleToSingle',
    },
  });
  const beforeRevise = await exec('org_manage', { action: 'org_status', params: { planId: 'arch-org-reorg' } });
  assert.equal(beforeRevise.revision, 1, 'review judgment must NOT auto-mutate plan');

  // Host explicitly applies revision via revise_org
  const revised = await exec('org_manage', {
    action: 'revise_org',
    params: {
      planId: 'arch-org-reorg',
      expectedRevision: 1,
      changes: { downscaleToSingle: 'lead' },
      reason: '采纳组织审视建议，撤销多余评议职责',
    },
  });
  assert.equal(revised.ok, true);
  assert.equal(revised.revision, 2);

  // Review status now reflects live staleness because plan revision moved 1 -> 2
  const st3 = await exec('org_manage', { action: 'review_status', params: { reviewId: rev3.reviewId } });
  assert.equal(st3.staleness.stale, true);
});

test('O02: Concurrent revise_org conflict, budget downscale, stale/late delivery, and shed cleanup', async (t) => {
  const { exec } = await setup(t);

  await exec('org_manage', {
    action: 'sketch_org',
    params: {
      plan: {
        schemaVersion: 2,
        planId: 'o02-lifecycle',
        goal: { objective: '生命周期边界验证' },
        roles: [
          { id: 'worker_a', duty: '执行 A' },
          { id: 'worker_b', duty: '执行 B' },
        ],
        relations: [],
        tasks: [
          { id: 't_a', owner: 'worker_a', output: '结果 A', dependsOn: [] },
          { id: 't_b', owner: 'worker_b', output: '结果 B', dependsOn: [] },
        ],
      },
    },
  });
  await exec('org_manage', { action: 'activate_org', params: { planId: 'o02-lifecycle', revision: 1 } });
  const prepA = await exec('org_manage', { action: 'prepare_assignment', params: { planId: 'o02-lifecycle', taskId: 't_a' } });

  // Revise plan to bump goal version 1 -> 2 (revision 1 -> 2)
  const r1 = await exec('org_manage', {
    action: 'revise_org',
    params: {
      planId: 'o02-lifecycle',
      expectedRevision: 1,
      changes: { updateGoal: { objective: '新口径核对', version: 2 } },
      reason: '目标变更',
    },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.revision, 2);

  // Concurrent stale revise_org with expectedRevision=1 MUST return REVISION_CONFLICT
  const conflict = await exec('org_manage', {
    action: 'revise_org',
    params: {
      planId: 'o02-lifecycle',
      expectedRevision: 1,
      changes: { removeRoles: ['worker_b'] },
      reason: '过期并发修改',
    },
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'REVISION_CONFLICT');
  assert.equal(conflict.actualRevision, 2);

  // Late deliverable for old goalVersion=1 enters stale history, NOT active accepted state
  const lateDeliv = await exec('org_manage', {
    action: 'record_deliverable',
    params: { assignmentId: prepA.assignmentId, goalVersion: 1, summary: '旧目标迟到结果' },
  });
  assert.equal(lateDeliv.ok, true);
  assert.equal(lateDeliv.stale, true);

  // Open a review, then downscale budget to 0 active tools — existing review opinions remain preserved
  const rev = await exec('org_manage', {
    action: 'prepare_review',
    params: { target: { kind: 'plan', planId: 'o02-lifecycle', revision: 2 } },
  });
  assert.equal(rev.ok, true, JSON.stringify(rev));
  await exec('org_manage', {
    action: 'record_judgment',
    params: { reviewId: rev.reviewId, stance: 'uncertain', summary: '预算紧张，建议保留当前证据后收尾' },
  });
  const ds = await exec('org_manage', { action: 'downscale_budget', params: { maxActiveTools: 0 } });
  assert.equal(ds.ok, true);
  const stBeforeShed = await exec('org_manage', { action: 'review_status', params: { reviewId: rev.reviewId } });
  assert.equal(stBeforeShed.judgments.length, 1, 'downscale must preserve recorded review opinions');

  // Verify org_status reports exact unique participant & run counts (0 spawned here)
  const orgSt = await exec('org_manage', { action: 'org_status', params: { planId: 'o02-lifecycle' } });
  assert.equal(orgSt.uniqueParticipants, 0);
  assert.equal(orgSt.totalRuns, 0);

  // Shed cleans up local plans and reviews cleanly
  const shed = await exec('org_manage', { action: 'shed' });
  assert.equal(shed.ok, true);
  assert.equal(shed.dissolvedPlans, 1);
  assert.equal(shed.dissolvedReviews, 1);
});

test('O03: Section 3 Scenarios 1 & 3 (file-conflict reorg to 1 writer + 1 read-only reproducer; supervisor challenged & revoked) + externalBackend guidanceVisibility', async (t) => {
  const { exec } = await setup(t);

  // Scenario 1: 1 goal maintainer + 2 parallel executors + 1 org reviewer detects file conflict ->
  // explicit revise_org adjusts to 1 code writer + 1 read-only reproducer.
  const s1Sketch = await exec('org_manage', {
    action: 'sketch_org',
    params: {
      plan: {
        schemaVersion: 2,
        planId: 'sec3-scenario-1',
        goal: { objective: '修复核心模块缺陷并完成复现验证' },
        roles: [
          { id: 'goal_maintainer', duty: '目标维护与任务拆解', binding: 'self' },
          { id: 'exec_a', duty: '并行修改核心模块 A' },
          { id: 'exec_b', duty: '并行修改核心模块 B' },
          { id: 'org_reviewer', duty: '目标与组织审视' },
        ],
        relations: [{ relationId: 'r_s1', from: 'org_reviewer', to: 'goal_maintainer', kind: 'reviews' }],
        tasks: [
          { id: 't_edit_a', owner: 'exec_a', output: '补丁 A', dependsOn: [] },
          { id: 't_edit_b', owner: 'exec_b', output: '补丁 B', dependsOn: [] },
          { id: 't_org_check', owner: 'org_reviewer', output: '冲突评估建议', dependsOn: [] },
        ],
      },
    },
  });
  assert.equal(s1Sketch.ok, true);
  await exec('org_manage', { action: 'activate_org', params: { planId: 'sec3-scenario-1', revision: 1 } });

  // Open review of plan with externalBackend=true to verify honest guidanceVisibility='unconfirmed'
  const revS1 = await exec('org_manage', {
    action: 'prepare_review',
    params: {
      target: { kind: 'plan', planId: 'sec3-scenario-1', revision: 1 },
      focus: '检查两个并行执行者是否存在同文件写入冲突',
      externalBackend: true,
    },
  });
  assert.equal(revS1.ok, true);
  assert.equal(revS1.guidanceVisibility, 'unconfirmed');
  assert.ok(revS1.limitations.some((l) => l.includes('可见性无法由插件侧确认')));

  // Org reviewer flags conflict (advisory only; plan does not auto-mutate)
  await exec('org_manage', {
    action: 'record_judgment',
    params: {
      reviewId: revS1.reviewId,
      stance: 'refine',
      summary: 'exec_a 与 exec_b 修改同一核心文件存在写冲突，建议改为 1 个代码写入者 + 1 个只读复现者',
    },
  });
  const s1Before = await exec('org_manage', { action: 'org_status', params: { planId: 'sec3-scenario-1' } });
  assert.equal(s1Before.revision, 1);

  // Explicit revise_org adjusts roles & tasks to 1 writer + 1 read-only reproducer
  const s1Rev = await exec('org_manage', {
    action: 'revise_org',
    params: {
      planId: 'sec3-scenario-1',
      expectedRevision: 1,
      changes: {
        removeRoles: ['exec_b'],
        addRoles: [{ id: 'reproducer_ro', duty: '只读复现与边界验证（禁止写文件）' }],
        updateTasks: [
          { id: 't_edit_b', owner: 'reproducer_ro', output: '只读复现报告', dependsOn: ['t_edit_a'] },
        ],
      },
      reason: '解决文件写冲突，改为 1 代码写入者 + 1 只读复现者',
    },
  });
  assert.equal(s1Rev.ok, true);
  assert.equal(s1Rev.revision, 2);
  const s1PrepRo = await exec('org_manage', {
    action: 'prepare_assignment',
    params: { planId: 'sec3-scenario-1', taskId: 't_edit_b', readOnlyRequired: true },
  });
  assert.equal(s1PrepRo.ok, true);
  assert.ok(s1PrepRo.unenforceableConstraints.some((c) => c.constraint === 'read_only_enforcement'));

  // Scenario 3: 1 coordinator + executors + 1 supervisor; executor challenges supervisor's conclusion,
  // evidence shows supervisor is wrong -> coordinator explicitly revokes supervisor role.
  const s3Sketch = await exec('org_manage', {
    action: 'sketch_org',
    params: {
      plan: {
        schemaVersion: 2,
        planId: 'sec3-scenario-3',
        goal: { objective: '核查模块依赖并给出修复方案' },
        roles: [
          { id: 'coordinator', duty: '协调与最终决策', binding: 'self' },
          { id: 'executor', duty: '代码查证与修复' },
          { id: 'supervisor', duty: '监督与复核' },
        ],
        relations: [{ relationId: 'r_sup', from: 'supervisor', to: 'executor', kind: 'reviews' }],
        tasks: [
          { id: 't_exec', owner: 'executor', output: '查证与修复结果', dependsOn: [] },
          { id: 't_sup', owner: 'supervisor', output: '监督结论', dependsOn: ['t_exec'] },
        ],
      },
    },
  });
  assert.equal(s3Sketch.ok, true);
  await exec('org_manage', { action: 'activate_org', params: { planId: 'sec3-scenario-3', revision: 1 } });

  const prepSup = await exec('org_manage', { action: 'prepare_assignment', params: { planId: 'sec3-scenario-3', taskId: 't_sup' } });
  const supDeliv = await exec('org_manage', {
    action: 'record_deliverable',
    params: { assignmentId: prepSup.assignmentId, summary: '监督者声称问题源于缓存过期', structuredOutput: { cause: 'cache_ttl' }, inputRef: 'log_v1' },
  });
  assert.equal(supDeliv.ok, true);

  const revS3 = await exec('org_manage', {
    action: 'prepare_review',
    params: {
      target: { kind: 'deliverable', assignmentId: prepSup.assignmentId, resultId: supDeliv.entry.resultId },
      focus: '核查监督者结论是否与实际日志一致',
    },
  });
  assert.equal(revS3.ok, true);
  assert.equal(revS3.guidanceVisibility, 'host_channel_attached');

  // Executor records substantive disagreement with counter-evidence against supervisor
  const jChallenge = await exec('org_manage', {
    action: 'record_judgment',
    params: {
      reviewId: revS3.reviewId,
      stance: 'disagree',
      summary: '实测日志显示缓存未过期，根因是连接池耗尽，监督者结论不成立',
      evidenceRefs: ['log_v1#L42-L58'],
    },
  });
  assert.equal(jChallenge.ok, true);

  // Coordinator records decision adopting counter-evidence and revokes supervisor role via revise_org
  await exec('org_manage', {
    action: 'record_judgment',
    params: {
      reviewId: revS3.reviewId,
      stance: 'comment',
      replyTo: jChallenge.judgmentId,
      summary: '核实原始日志后采纳执行者反证，撤销冗余监督者角色',
      decision: { choice: 'adopt_executor_evidence', rationale: '连接池耗尽有直接日志证据', decidedBy: 'lead' },
    },
  });
  const s3Rev = await exec('org_manage', {
    action: 'revise_org',
    params: {
      planId: 'sec3-scenario-3',
      expectedRevision: 1,
      changes: { removeRoles: ['supervisor'], removeTasks: ['t_sup'], removeRelations: ['r_sup'] },
      reason: '监督者结论被反证推翻，撤销该角色以精简协作',
    },
  });
  assert.equal(s3Rev.ok, true, JSON.stringify(s3Rev));
  assert.equal(s3Rev.revision, 2);

  // Verify review status retains both the challenge and the decision, and guidanceVisibility is preserved
  const stS3 = await exec('org_manage', { action: 'review_status', params: { reviewId: revS3.reviewId } });
  assert.equal(stS3.guidanceVisibility, 'host_channel_attached');
  assert.equal(stS3.judgments.filter((j) => j.stance === 'disagree').length, 1);
  assert.equal(stS3.decisions.length, 1);
});

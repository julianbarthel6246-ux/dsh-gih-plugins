import test from 'node:test';
import assert from 'node:assert/strict';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import {
  DshCollaborationBridge,
  probeHostCollaborationCapabilities,
} from '../../src/dsh-collaboration.js';

test('R1: OrganizationPlanManager v2 allows cyclic participant relations & multi-edges while rejecting cyclic hard task dependencies with exact cyclePath', () => {
  const mgr = new OrganizationPlanManager();

  // Pattern 1: 写手-评审-裁决循环 (cyclic mutual supervision + multiple relations between same pair)
  const planInput = {
    schemaVersion: 2,
    goal: { objective: '核对订单汇总并确保无重复计费', criteria: ['输出去重总金额'] },
    roles: [
      { id: 'writer', role: '执行写手' },
      { id: 'reviewer', role: '独立评审' },
      { id: 'arbiter', role: '裁决者' },
    ],
    relations: [
      { relationId: 'rel_submit', from: 'writer', to: 'reviewer', kind: 'hands_off_to', authority: 'submit_draft' },
      { relationId: 'rel_review', from: 'reviewer', to: 'writer', kind: 'reviews', authority: 'request_changes' },
      { relationId: 'rel_escalate_w', from: 'writer', to: 'arbiter', kind: 'consults', authority: 'appeal' },
      { relationId: 'rel_escalate_r', from: 'reviewer', to: 'arbiter', kind: 'challenges', authority: 'dissent' },
      { relationId: 'rel_decide', from: 'arbiter', to: 'writer', kind: 'supervises', authority: 'final_decision' },
    ],
    tasks: [
      { id: 't_draft', title: '初算汇总', owner: 'writer', dependsOn: [] },
      { id: 't_audit', title: '独立复核', owner: 'reviewer', dependsOn: ['t_draft'] },
      { id: 't_final', title: '最终裁决', owner: 'arbiter', dependsOn: ['t_audit'] },
    ],
    decisionRule: { kind: 'arbiter_decision', arbiterId: 'arbiter', preserveDissent: true },
    revisionTriggers: ['发现重复订单或目标口径变更'],
    exitConditions: ['arbiter 确认通过'],
  };

  const created = mgr.sketchPlan({ ...planInput, opKey: 'create-p1' }, { opKey: 'create-p1' });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.plan.schemaVersion, 2);

  // Idempotent opKey replay returns same plan without duplicating
  const replay = mgr.sketchPlan({ ...planInput, opKey: 'create-p1' }, { opKey: 'create-p1' });
  assert.equal(replay.ok, true);
  assert.equal(replay.plan.planId, created.plan.planId);

  // Pattern 2 & 3: 互相监督 + 随时中断 + 保留反对意见
  const p2 = mgr.sketchPlan({
    schemaVersion: 2,
    goal: { objective: '主办-交叉复核-保留反对意见' },
    roles: [
      { id: 'lead', role: '主办' },
      { id: 'checker', role: '交叉复核' },
      { id: 'supervisor', role: '监督者' },
    ],
    relations: [
      { relationId: 'r1', from: 'lead', to: 'checker', kind: 'hands_off_to' },
      { relationId: 'r2', from: 'checker', to: 'lead', kind: 'challenges' },
      { relationId: 'r3', from: 'supervisor', to: 'lead', kind: 'supervises', authority: 'stop_on_drift' },
      { relationId: 'r4', from: 'lead', to: 'supervisor', kind: 'critiques_org', authority: 'log_dissent' },
    ],
    tasks: [
      { id: 't1', title: '执行', owner: 'lead', dependsOn: [] },
      { id: 't2', title: '复核', owner: 'checker', dependsOn: ['t1'] },
    ],
    decisionRule: { kind: 'consensus_with_dissent', preserveDissent: true },
  });
  assert.equal(p2.ok, true, JSON.stringify(p2));
  const check2 = mgr.checkPlan({ planId: p2.plan.planId });
  assert.equal(check2.ok, true);

  // Cyclic hard task dependencies MUST be rejected with exact cyclePath
  const badCycle = mgr.sketchPlan({
    schemaVersion: 2,
    goal: { objective: '非法任务环' },
    roles: [{ id: 'a', role: 'A' }, { id: 'b', role: 'B' }],
    relations: [],
    tasks: [
      { id: 'task_a', title: 'A', owner: 'a', dependsOn: ['task_b'] },
      { id: 'task_b', title: 'B', owner: 'b', dependsOn: ['task_a'] },
    ],
  });
  assert.equal(badCycle.ok, false);
  assert.equal(badCycle.code, 'HARD_DEPENDENCY_CYCLE');
  assert.ok(Array.isArray(badCycle.diagnostics?.cyclePath) && badCycle.diagnostics.cyclePath.length >= 3);
  assert.equal(badCycle.diagnostics.cyclePath[0], badCycle.diagnostics.cyclePath.at(-1));
});

test('R2 & R4 & R5: Order-audit CSV (183 vs 143 + goal change), stale late result routing, shared-identity non-independence reverse test, and degradation probe', () => {
  const mgr = new OrganizationPlanManager();
  const collab = new DshCollaborationBridge({ parentSessionId: 'parent_1' });

  const planRes = mgr.sketchPlan({
    schemaVersion: 2,
    goal: { objective: '统计订单 CSV (001,60; 002,83; 001,40) 总金额', criteria: ['输出数值结果'] },
    roles: [
      { id: 'executor', role: '初算执行者' },
      { id: 'reviewer', role: '独立复核者' },
    ],
    relations: [
      { relationId: 'r_rev', from: 'reviewer', to: 'executor', kind: 'reviews' },
      { relationId: 'r_fb', from: 'executor', to: 'reviewer', kind: 'hands_off_to' },
    ],
    tasks: [
      { id: 't_sum', title: '计算订单金额', owner: 'executor', dependsOn: [] },
      { id: 't_check', title: '复核重复订单', owner: 'reviewer', dependsOn: ['t_sum'] },
    ],
    decisionRule: { kind: 'reviewer_signoff', preserveDissent: true },
  });
  assert.equal(planRes.ok, true, JSON.stringify(planRes));
  const planId = planRes.plan.planId;
  assert.equal(mgr.activatePlan({ planId }).ok, true);

  // Prepare & bind assignment 1 (executor -> child_exec_1)
  const a1 = collab.prepareAssignment({ plan: mgr.getPlan(planId).plan, roleId: 'executor', taskId: 't_sum' });
  assert.equal(a1.ok, true, JSON.stringify(a1));
  collab.observeSubagentStart({ runId: 'run_1', id: 'child_exec_1', parentSessionId: 'parent_1', provider: 'subagent' });
  const rec1 = collab.observeToolResult({
    toolName: 'subagent',
    callId: 'call_exec_1',
    args: { name: 'exec-worker', prompt: 'Sum 001:60, 002:83, 001:40' },
    result: { runId: 'run_1', id: 'child_exec_1', name: 'exec-worker' },
    isError: false,
  });
  const b1 = collab.bindAssignment({
    assignmentId: a1.assignmentId,
    receiptRef: rec1.receiptRef,
    childSessionId: 'child_exec_1',
  });
  assert.equal(b1.ok, true, JSON.stringify(b1));

  // Prepare & bind assignment 2 (reviewer -> child_rev_2, distinct participant)
  const a2 = collab.prepareAssignment({ plan: mgr.getPlan(planId).plan, roleId: 'reviewer', taskId: 't_check' });
  collab.observeSubagentStart({ runId: 'run_2', id: 'child_rev_2', parentSessionId: 'parent_1', provider: 'subagent' });
  const rec2 = collab.observeToolResult({
    toolName: 'subagent',
    callId: 'call_rev_2',
    args: { name: 'rev-worker', prompt: 'Audit duplicate order IDs' },
    result: { runId: 'run_2', id: 'child_rev_2', name: 'rev-worker' },
    isError: false,
  });
  const b2 = collab.bindAssignment({
    assignmentId: a2.assignmentId,
    receiptRef: rec2.receiptRef,
    childSessionId: 'child_rev_2',
  });
  assert.equal(b2.ok, true, JSON.stringify(b2));

  const statusIndep = collab.getStatusForPlan(mgr.getPlan(planId));
  assert.equal(statusIndep.uniqueParticipants, 2);
  assert.equal(statusIndep.totalRuns, 2);
  assert.equal(statusIndep.independence.observed, 'distinct_sessions_context_isolation_unknown');

  // Reviewer spots duplicate order 001 -> goal revised from 183 to deduplicated 143 (goal.version -> 2)
  const revGoal = mgr.revisePlan({
    planId,
    expectedRevision: mgr.getPlan(planId).plan.revision,
    reason: '复核发现订单 001 重复出现（60 与 40），口径改为按订单号去重保留首次金额',
    changes: {
      updateGoal: { objective: '按订单号去重后统计总金额（001:60 + 002:83 = 143）', criteria: ['去重后输出 143'] },
    },
  });
  assert.equal(revGoal.ok, true, JSON.stringify(revGoal));
  assert.equal(revGoal.plan.goal.version, 2);

  // Late result for goalVersion 1 (183) MUST be routed to stale_for_old_goal, never overwriting v2!
  const late183 = collab.recordResultDelivery({
    assignmentId: a1.assignmentId,
    goalVersion: 1,
    summary: 'Raw sum = 183',
    currentPlanGoalVersion: 2,
  });
  assert.equal(late183.ok, true);
  assert.equal(late183.stale, true);
  assert.equal(late183.routedToHistory, true);

  // Fresh v2 assignment delivers 143 and is accepted
  const a3 = collab.prepareAssignment({ plan: mgr.getPlan(planId).plan, roleId: 'executor', taskId: 't_sum' });
  const rec3 = collab.observeToolResult({
    toolName: 'send_message',
    callId: 'call_msg_3',
    args: { to: 'exec-worker', message: 'Recompute deduplicated total' },
    result: { messageId: 'msg_3' },
    isError: false,
  });
  collab.bindAssignment({ assignmentId: a3.assignmentId, receiptRef: rec3.receiptRef, childSessionId: 'child_exec_1' });
  const fresh143 = collab.recordResultDelivery({
    assignmentId: a3.assignmentId,
    goalVersion: 2,
    summary: 'Deduplicated sum = 143',
    currentPlanGoalVersion: 2,
  });
  assert.equal(fresh143.ok, true);
  assert.equal(fresh143.stale, false);
  const acc = collab.acceptDeliverable({ assignmentId: a3.assignmentId, resultId: fresh143.entry.resultId, verifiedBy: 'reviewer', checkSummary: 'verified 143', passed: true });
  assert.equal(acc.ok, true);

  // Reverse test: two assignments bound to the SAME childSessionId must NOT claim independence!
  const samePlan = mgr.sketchPlan({
    schemaVersion: 2,
    goal: { objective: '同体反证测试' },
    roles: [{ id: 'p_a', role: 'A' }, { id: 'p_b', role: 'B' }],
    relations: [{ relationId: 'r_ab', from: 'p_a', to: 'p_b', kind: 'reviews' }],
    tasks: [{ id: 'ta', title: 'A', owner: 'p_a' }, { id: 'tb', title: 'B', owner: 'p_b' }],
  }).plan;
  mgr.activatePlan({ planId: samePlan.planId });
  const sa1 = collab.prepareAssignment({ plan: mgr.getPlan(samePlan.planId).plan, roleId: 'p_a', taskId: 'ta' });
  const sa2 = collab.prepareAssignment({ plan: mgr.getPlan(samePlan.planId).plan, roleId: 'p_b', taskId: 'tb' });
  collab.observeSubagentStart({ runId: 'r1', id: 'same_agent_id', parentSessionId: 'parent_1' });
  collab.observeSubagentStart({ runId: 'r2', id: 'same_agent_id', parentSessionId: 'parent_1' });
  const sr1 = collab.observeToolResult({ toolName: 'subagent', callId: 'c1', result: { runId: 'r1', id: 'same_agent_id' }, isError: false });
  const sr2 = collab.observeToolResult({ toolName: 'subagent', callId: 'c2', result: { runId: 'r2', id: 'same_agent_id' }, isError: false });
  collab.bindAssignment({ assignmentId: sa1.assignmentId, receiptRef: sr1.receiptRef, childSessionId: 'same_agent_id' });
  collab.bindAssignment({ assignmentId: sa2.assignmentId, receiptRef: sr2.receiptRef, childSessionId: 'same_agent_id' });

  const sameStatus = collab.getStatusForPlan(mgr.getPlan(samePlan.planId));
  assert.equal(sameStatus.uniqueParticipants, 1);
  assert.equal(sameStatus.totalRuns, 2);
  assert.equal(sameStatus.independence.observed, 'shared_identity_self_check');

  // Graceful degradation probe when host lacks delegation tools
  const degraded = probeHostCollaborationCapabilities(['cap_discover'], { teamEnabled: false, delegationAllowed: false });
  assert.equal(degraded.canSpawnSubagent, false);
  assert.equal(degraded.canMessage, false);
  assert.equal(degraded.canInterrupt, false);
  assert.ok(Array.isArray(degraded.degradations) && degraded.degradations.length > 0);
});

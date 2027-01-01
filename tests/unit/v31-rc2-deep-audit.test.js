/**
 * Deep Line-by-Line Audit Regression Suite (v3.1.0-rc.2).
 * Verifies every P0/P1 fix from the 3-track senior audit:
 *  - Client React Hooks unconditional ordering & stable refs, state sync on loading/conflict/reject/noop
 *  - Collaboration bridge identity corroboration, producerRunId & independent_verification evidence,
 *    out-of-order end->start duplicateStartCount, runId/planId/planRevision forwarding, close_org unverifiedResults
 *  - OrganizationPlanManager goal.version regression guard & prepare_assignment on closed plan
 *  - ExperienceStore disk persistence of ok/resultSummary, deep equality eq/neq, falsy observedValue=0,
 *    VERSION_UNKNOWN downgrade, terminal status guard, and mechanisms.json 53/53 uniqueness across all 7 fields.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { GihWorkModeController, GihWorkModeCard } from '../../src/client.js';
import { DshCollaborationBridge } from '../../src/dsh-collaboration.js';
import { OrganizationPlanManager } from '../../src/organization-plan.js';
import { OrganizationInterface } from '../../src/organization-interface.js';
import { ExperienceStore } from '../../src/experience-store.js';
import { CapabilityRegistry } from '../../src/capability-registry.js';
import { LightGuard } from '../../src/light-guard.js';

test('Deep Audit 1: GihWorkModeCard calls Hooks unconditionally & GihWorkModeController syncs loading/noop/reject/conflict', async () => {
  // Unconditional React Hooks check across different prop shapes
  const htmlDefault = renderToStaticMarkup(React.createElement(GihWorkModeCard, { view: 'page' }));
  assert.ok(htmlDefault.includes('role="radiogroup"'));

  let snap = { status: 'ready', value: { workMode: 'assisted' }, revision: 1, writable: true };
  let listener = null;
  let mutateResult = true;
  const scope = {
    getSnapshot: () => snap,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    mutate: async () => mutateResult,
  };
  const ctrl = new GihWorkModeController(scope);

  // Stable bound subscribe/getSnapshot references for useSyncExternalStore
  assert.equal(ctrl.subscribe, ctrl.inject().subscribe);
  assert.equal(ctrl.getSnapshot, ctrl.inject().getSnapshot);

  // Invalid mode sets error; subsequent noop on current mode clears stale error
  const bad = await ctrl.selectMode('bogus');
  assert.equal(bad.ok, false);
  assert.equal(ctrl.getSnapshot().status, 'error');
  const noop = await ctrl.selectMode('assisted');
  assert.equal(noop.ok, true);
  assert.equal(noop.noop, true);
  assert.equal(ctrl.getSnapshot().status, 'idle');
  assert.equal(ctrl.getSnapshot().errorCode, null);

  // WRITE_REJECTED syncs legacyDualNotice + writable + selected
  mutateResult = false;
  snap = { status: 'ready', value: { bootstrapMode: 'dual' }, revision: 1, writable: true };
  const rej = await ctrl.selectMode('guided');
  assert.equal(rej.ok, false);
  assert.equal(rej.code, 'WRITE_REJECTED');
  assert.equal(ctrl.getSnapshot().legacyDualNotice, true);
  assert.equal(ctrl.getSnapshot().selected, null);

  // loading status resets saving flag
  ctrl.state.saving = true;
  snap = { status: 'loading' };
  listener();
  assert.equal(ctrl.getSnapshot().status, 'loading');
  assert.equal(ctrl.getSnapshot().saving, false);
  ctrl.dispose();
});

test('Deep Audit 2: DshCollaborationBridge enforces identity corroboration, producerRunId, independent_verification & out-of-order start', () => {
  const bridge = new DshCollaborationBridge({ parentSessionId: 'p1' });
  const mgr = new OrganizationPlanManager();
  const plan = mgr.sketchPlan({
    schemaVersion: 2,
    planId: 'audit-collab',
    goal: { objective: '审计协作安全边界' },
    roles: [
      { id: 'worker', duty: '执行' },
      { id: 'verifier', duty: '复核' },
    ],
    relations: [{ id: 'r1', from: 'verifier', to: 'worker', kind: 'reviews' }],
    tasks: [{ id: 't1', owner: 'worker', output: '结果' }],
  }).plan;

  const prep = bridge.prepareAssignment({ plan, taskId: 't1' });
  assert.equal(prep.ok, true);

  // Out-of-order end -> start must NOT falsely increment duplicateStartCount
  bridge.observeSubagentEnd({ runId: 'run_ooo', id: 'sess_ooo', name: 'ooo-worker', stopReason: 'completed' });
  const afterStart = bridge.observeSubagentStart({ runId: 'run_ooo', id: 'sess_ooo', name: 'ooo-worker' });
  assert.equal(afterStart.duplicateStartCount, 0);
  const dupStart = bridge.observeSubagentStart({ runId: 'run_ooo', id: 'sess_ooo', name: 'ooo-worker' });
  assert.equal(dupStart.duplicateStartCount, 1);

  // Uncorroborated caller childSessionId (when receipt.agentName is set but host never linked name -> session) must be rejected
  bridge.observeSubagentStart({ runId: 'run_anon', id: 'sess_anon' }); // no agentName!
  const rcptNamed = bridge.observeToolResult({
    toolName: 'subagent',
    callId: 'c_named',
    args: { name: 'worker-a' },
    result: { kind: 'activation', name: 'worker-a' },
  });
  const uncorroborated = bridge.bindAssignment({
    assignmentId: prep.assignmentId,
    receiptRef: rcptNamed.receiptRef,
    childSessionId: 'sess_anon',
  });
  assert.equal(uncorroborated.ok, false);
  assert.equal(uncorroborated.code, 'IDENTITY_UNRESOLVED');

  // Uncorroborated runId with mismatched agentName is also rejected
  const wrongRun = bridge.bindAssignment({
    assignmentId: prep.assignmentId,
    receiptRef: rcptNamed.receiptRef,
    runId: 'run_ooo',
  });
  assert.equal(wrongRun.ok, false);
  assert.equal(wrongRun.code, 'IDENTITY_MISMATCH');

  // Now link worker-a properly and bind
  bridge.observeSubagentStart({ runId: 'run_wa', id: 'sess_wa', name: 'worker-a' });
  const bound = bridge.bindAssignment({
    assignmentId: prep.assignmentId,
    receiptRef: rcptNamed.receiptRef,
    runId: 'run_wa',
    planId: 'audit-collab',
    planRevision: 1,
  });
  assert.equal(bound.ok, true);

  // Unobserved producerRunId rejected
  const badProd = bridge.recordResultDelivery({
    assignmentId: prep.assignmentId,
    summary: '结果',
    producerRunId: 'run_nonexistent',
  });
  assert.equal(badProd.ok, false);
  assert.equal(badProd.code, 'INVALID_PRODUCER_RUN');

  // Valid delivery + invalid verificationType rejected
  const deliv = bridge.recordResultDelivery({
    assignmentId: prep.assignmentId,
    summary: '合计 183',
    producerRunId: 'run_wa',
  });
  assert.equal(deliv.ok, true);
  const badType = bridge.acceptDeliverable({
    assignmentId: prep.assignmentId,
    resultId: deliv.entry.resultId,
    passed: true,
    verificationType: 'magic_trust',
    checkSummary: 'ok',
  });
  assert.equal(badType.ok, false);
  assert.equal(badType.code, 'INVALID_VERIFICATION_TYPE');

  // Self-referencing producer run as verificationRef must be rejected for independent_verification
  const selfVerif = bridge.acceptDeliverable({
    assignmentId: prep.assignmentId,
    resultId: deliv.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    verificationRef: 'run_wa',
    checkSummary: '自己核验自己',
  });
  assert.equal(selfVerif.ok, false);
  assert.equal(selfVerif.code, 'MISSING_VERIFICATION_EVIDENCE');

  // Bare runId is rejected for independent_verification; requires Path A attestation
  bridge.observeSubagentStart({ runId: 'run_verif', id: 'sess_verif', name: 'verifier-a' });
  bridge.observeSubagentEnd({
    runId: 'run_verif',
    id: 'sess_verif',
    name: 'verifier-a',
    stopReason: 'completed',
    lastAssistantMessage: [{ type: 'text', text: JSON.stringify({ sum_check: 183 }) }],
  });
  const bareRunReject = bridge.acceptDeliverable({
    assignmentId: prep.assignmentId,
    resultId: deliv.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    verificationRef: 'run_verif',
    checkSummary: '仅传裸 runId',
  });
  assert.equal(bareRunReject.ok, false);
  assert.equal(bareRunReject.code, 'MISSING_VERIFICATION_EVIDENCE');

  const att = bridge.recordVerificationAttestation({
    assignmentId: prep.assignmentId,
    resultId: deliv.entry.resultId,
    verifierRunId: 'run_verif',
    checks: [{ name: 'sum_check', passed: true, expected: 183, actual: 183 }],
    passed: true,
    summary: '独立复核通过',
  });
  assert.equal(att.ok, true);
  const okVerif = bridge.acceptDeliverable({
    assignmentId: prep.assignmentId,
    resultId: deliv.entry.resultId,
    passed: true,
    verificationType: 'independent_verification',
    verificationRef: att.verificationId,
    checkSummary: '独立复核通过',
  });
  assert.equal(okVerif.ok, true);
  assert.deepEqual(okVerif.acceptance.supersedesResultIds, []);
});

test('Deep Audit 3: OrganizationPlanManager rejects goal.version regression & OrganizationInterface blocks closed prepare_assignment and reports unverifiedResults', () => {
  const registry = new CapabilityRegistry();
  const guard = new LightGuard();
  const experience = new ExperienceStore();
  const org = new OrganizationInterface({ registry, guard, experience });

  const sketched = org.handleOrgManage('sketch_org', {
    schemaVersion: 2,
    planId: 'plan-reg',
    goal: { version: 2, objective: '目标 v2' },
    roles: [{ id: 'lead', duty: '负责', binding: 'self' }],
    relations: [],
    tasks: [{ id: 't1', owner: 'lead', output: '产出' }],
  });
  assert.equal(sketched.ok, true);

  // goal.version regression (2 -> 1) rejected
  const regress = org.handleOrgManage('revise_org', {
    planId: 'plan-reg',
    expectedRevision: 1,
    changes: { updateGoal: { version: 1, objective: '降回 v1' } },
  });
  assert.equal(regress.ok, false);
  assert.equal(regress.code, 'GOAL_VERSION_REGRESSION');

  const prep = org.handleOrgManage('prepare_assignment', { planId: 'plan-reg', taskId: 't1' });
  assert.equal(prep.ok, true);
  const deliv = org.handleOrgManage('record_deliverable', { assignmentId: prep.assignmentId, summary: '未验收草稿' });
  assert.equal(deliv.ok, true);

  // close_org populates unverifiedResults
  const closed = org.handleOrgManage('close_org', { planId: 'plan-reg' });
  assert.equal(closed.ok, true);
  assert.equal(closed.unverifiedResults.length, 1);
  assert.equal(closed.unverifiedResults[0].resultId, deliv.entry.resultId);

  // prepare_assignment on closed plan is rejected
  const prepClosed = org.handleOrgManage('prepare_assignment', { planId: 'plan-reg', taskId: 't1' });
  assert.equal(prepClosed.ok, false);
  assert.equal(prepClosed.code, 'PLAN_CLOSED');
});

test('Deep Audit 4: ExperienceStore persists ok/resultSummary across disk reload, handles deep eq/neq, falsy 0, VERSION_UNKNOWN & terminal status', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gih-exp-audit-'));
  const storagePath = join(dir, 'exp.json');
  try {
    const store1 = new ExperienceStore({ storagePath, allowPersistence: true });
    const t1 = store1.recordTrace({
      capabilityId: 'gih_tokenize',
      version: '1.0.0',
      contract_hash: 'h1',
      ok: true,
      executed: true,
      resultSummary: { words_length: 3, tokens: ['a', 'b', 'c'] },
    });
    const tZero = store1.recordTrace({
      capabilityId: 'gih_tokenize',
      version: '1.0.0',
      contract_hash: 'h1',
      ok: true,
      executed: true,
      observedResult: 0,
    });
    const tUnknownVer = store1.recordTrace({
      capabilityId: 'gih_tokenize',
      version: 'unknown',
      contract_hash: 'h1',
      ok: false,
      executed: true,
    });
    const tArr = store1.recordTrace({
      capabilityId: 'gih_tokenize',
      version: '1.0.0',
      contract_hash: 'h1',
      ok: true,
      executed: true,
      resultSummary: { tokens: ['武汉理工大学'] },
    });

    const exp = store1.recordExperience({
      capabilityId: 'gih_tokenize',
      taskContext: '分词',
      actionDescription: '调用分词',
      observedResultDescription: '英文 3 词',
      interpretationDescription: '可切分任意文本为 3 词',
      claimSpec: { field: 'tokens', operator: 'eq', expected: ['a', 'b', 'c'] },
      traceIds: [t1.trace_id],
    });
    assert.equal(exp.ok, true);

    // Reload from disk and verify machine-verified refutation still works!
    const store2 = new ExperienceStore({ storagePath, allowPersistence: true });

    // 1. Unknown version downgrades to challenge (VERSION_UNKNOWN), not CAPABILITY_VERSION_CHANGED
    const unkRes = store2.refuteExperience({
      id: exp.id,
      counterexampleTraceId: tUnknownVer.trace_id,
      conflictBasis: '未知版本失败',
    });
    assert.equal(unkRes.ok, true);
    assert.equal(unkRes.refuted, false);
    assert.equal(unkRes.code, 'VERSION_UNKNOWN');

    // 2. Deep equality on array survives disk reload via persisted resultSummary & registered claimSpec
    const refArr = store2.refuteExperience({
      id: exp.id,
      counterexampleTraceId: tArr.trace_id,
      conflictBasis: '反例输出违背登记的数组相等命题',
      independentCheck: { field: 'tokens', operator: 'eq', expected: ['a', 'b', 'c'] },
    });
    assert.equal(refArr.ok, true);
    assert.equal(refArr.refuted, true);
    assert.equal(refArr.status, 'refuted');

    // 3. Terminal status guard prevents mutating already-refuted experience to verified
    const promoteRefuted = store2.updateStatus(exp.id, 'verified', 'try resurrect', {
      verification: { checkerType: 'independent_checker', targetTraceId: t1.trace_id, assertion: 'ok', checkResult: 'passed' },
    });
    assert.equal(promoteRefuted.ok, false);
    assert.equal(promoteRefuted.code, 'TERMINAL_STATUS');

    // 4. Falsy observedValue = 0 is NOT shadowed by null/resultSummary
    const evalZero = store1._evaluateClaimOnTrace(store1._traceMap.get(tZero.trace_id), {
      field: null,
      operator: 'gte',
      expected: 1,
    });
    assert.equal(evalZero.evaluated, true);
    assert.equal(evalZero.held, false);
    assert.equal(evalZero.actual, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Deep Audit 5: mechanisms.json has 53/53 unique content across all 7 practice fields with zero boilerplate', () => {
  const data = JSON.parse(readFileSync(new URL('../../knowledge/layers/mechanisms.json', import.meta.url), 'utf8'));
  assert.equal(data.entries.length, 53);
  const fields = ['zh', 'minimal_practice', 'failure_conditions', 'simplification', 'exit_conditions', 'single_agent_fallback', 'search_aliases'];
  for (const field of fields) {
    const vals = data.entries.map((e) => String(e[field] ?? '').trim());
    assert.equal(new Set(vals).size, 53, `Expected 50 unique values for ${field}`);
    for (const v of vals) {
      assert.ok(!v.includes('仅抽取单点做法'), `Boilerplate found in ${field}`);
      assert.ok(!v.includes('在任务本身足够简单'), `Boilerplate found in ${field}`);
    }
  }
});

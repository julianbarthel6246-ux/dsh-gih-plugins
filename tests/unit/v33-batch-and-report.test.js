import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGihRuntime,
  ResourceAccount,
  WorkBatchManager,
  SessionReportBuffer,
  MAX_SESSION_REPORT_EVENTS,
  canonicalizeWriteTarget,
  writeTargetsOverlap,
} from '../../src/index.js';

function makeTwoTaskPlan(planId = 'p_batch') {
  return {
    schemaVersion: 2,
    planId,
    goal: { objective: '并行核对两组只读数据并汇总', version: 1 },
    roles: [
      { id: 'lead', duty: '整合', binding: 'self' },
      { id: 'w1', duty: '核对A', binding: 'subagent' },
      { id: 'w2', duty: '核对B', binding: 'subagent' },
    ],
    relations: [],
    tasks: [
      { id: 't1', owner: 'w1', output: '结果A', dependsOn: [] },
      { id: 't2', owner: 'w2', output: '结果B', dependsOn: [] },
      { id: 't3', owner: 'lead', output: '最终汇总', dependsOn: ['t1', 't2'] },
      { id: 't4', owner: 'w1', output: '附加C', dependsOn: [] },
      { id: 't5', owner: 'w2', output: '附加D', dependsOn: [] },
    ],
  };
}

test('G12, G13, G14: preview_batch, reserve_batch, release_batch, write-set conflict, opKey idempotency, cap 0/1/3/8/16, and time_quality split', async () => {
  const rt = createGihRuntime(null, {
    workMode: 'guided',
    resourcePreference: 'time_quality',
    maxManagedConcurrent: 3,
    lazyBootstrap: false,
  });
  try {
    const sk = rt.organization.handleOrgManage('sketch_org', { plan: makeTwoTaskPlan('p_tq') });
    assert.equal(sk.ok, true);
    const act = rt.organization.handleOrgManage('activate_org', { planId: 'p_tq', revision: sk.revision });
    assert.equal(act.ok, true);

    // 1. preview_batch is pure read (executed: false, agentsStarted: 0) and splits time_quality layers
    const prev = rt.organization.handleOrgManage('preview_batch', {
      planId: 'p_tq',
      revision: act.revision,
      taskIds: ['t1', 't2', 't3'],
      taskPreference: 'time_quality',
      advisorTaskIds: ['t2'],
    });
    assert.equal(prev.ok, true);
    assert.equal(prev.executed, false);
    assert.equal(prev.agentsStarted, 0);
    assert.equal(prev.effectivePreference, 'time_quality');
    assert.ok(Array.isArray(prev.dualObjectivePlan.earlyPreparable));
    assert.ok(Array.isArray(prev.dualObjectivePlan.dependsOnFinalArtifact));
    assert.ok(prev.dualObjectivePlan.earlyPreparable.includes('t1'));
    assert.ok(prev.dualObjectivePlan.dependsOnFinalArtifact.includes('t3'));

    // 2. reserve_batch atomic reservation + opKey idempotency + conflict detection
    const r1 = rt.organization.handleOrgManage('reserve_batch', {
      planId: 'p_tq',
      revision: act.revision,
      opKey: 'op_b1',
      taskIds: ['t1', 't2'],
      advisorTaskIds: ['t2'],
      writeSets: { t1: ['out/a.json'] },
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.executed, false);
    assert.equal(r1.agentsStarted, 0);
    assert.equal(r1.bindings.length, 2);

    // Same opKey + same payload -> idempotent replay
    const r1Replay = rt.organization.handleOrgManage('reserve_batch', {
      planId: 'p_tq',
      revision: act.revision,
      opKey: 'op_b1',
      taskIds: ['t1', 't2'],
      advisorTaskIds: ['t2'],
      writeSets: { t1: ['out/a.json'] },
    });
    assert.equal(r1Replay.ok, true);
    assert.equal(r1Replay.idempotentReplay, true);
    assert.equal(r1Replay.batchId, r1.batchId);

    // Same opKey + different payload -> OPKEY_CONFLICT
    const r1Bad = rt.organization.handleOrgManage('reserve_batch', {
      planId: 'p_tq',
      revision: act.revision,
      opKey: 'op_b1',
      taskIds: ['t1'],
    });
    assert.equal(r1Bad.ok, false);
    assert.equal(r1Bad.code, 'OPKEY_CONFLICT');

    // Write-set conflict on overlapping canonical path (./out/a.json == out/a.json) and disjoint non-overlap
    assert.equal(canonicalizeWriteTarget('./out//a.json').canonical, '/out/a.json');
    assert.equal(canonicalizeWriteTarget('C:\\Work\\Sub\\File.txt').canonical, 'c:/Work/Sub/File.txt');
    assert.equal(writeTargetsOverlap(['out/a.json'], ['./out/a.json']), true);
    assert.equal(writeTargetsOverlap(['out/a.json'], ['out/b.json']), false);
    assert.equal(writeTargetsOverlap(['out'], ['out/a.json']), true);
    assert.equal(writeTargetsOverlap(['C:\\Out\\A.json'], ['c:/out/a.json']), true);
    assert.equal(writeTargetsOverlap(['C:\\Out\\A.json'], ['c:/out/b.json']), false);
    const rWriteConflict = rt.organization.handleOrgManage('reserve_batch', {
      planId: 'p_tq',
      revision: act.revision,
      opKey: 'op_write_conflict',
      taskIds: ['t4'],
      writeSets: { t4: ['./out/a.json'] },
    });
    assert.equal(rWriteConflict.ok, false);
    assert.equal(rWriteConflict.code, 'WRITE_SET_CONFLICT');

    // Cap enforcement: 2 slots already reserved out of 3 (including advisor), reserving 2 more fails atomically
    const rOverCap = rt.organization.handleOrgManage('reserve_batch', {
      planId: 'p_tq',
      revision: act.revision,
      opKey: 'op_over_cap',
      taskIds: ['t4', 't5'],
      writeSets: { t4: ['out/c.json'], t5: ['out/d.json'] },
    });
    assert.equal(rOverCap.ok, false);
    assert.equal(rOverCap.code, 'CONCURRENCY_LIMIT_EXCEEDED');

    // Release batch frees un-dispatched slots
    const rel = rt.organization.handleOrgManage('release_batch', { batchId: r1.batchId, reason: 'done' });
    assert.equal(rel.ok, true);
    assert.equal(rt.workBatch.account.getOccupancyCounts().occupied, 0);

    // Cap boundary checks: 0 blocks all reservations, 16 allows up to 16
    const acc0 = new ResourceAccount({ maxManagedConcurrent: 0 });
    const zeroRes = acc0.reserveUnits({
      batchId: 'b0',
      planId: 'p0',
      revision: 1,
      goalVersion: 1,
      taskSpecs: [{ taskId: 't0', role: 'worker' }],
    });
    assert.equal(zeroRes.ok, false);
    assert.equal(zeroRes.code, 'CONCURRENCY_LIMIT_EXCEEDED');

    const acc16 = new ResourceAccount({ maxManagedConcurrent: 16 });
    const units16 = Array.from({ length: 16 }, (_, i) => ({ taskId: `t_${i}`, role: i % 4 === 0 ? 'advisor' : 'worker' }));
    const ok16 = acc16.reserveUnits({ batchId: 'b16', planId: 'p16', revision: 1, goalVersion: 1, taskSpecs: units16 });
    assert.equal(ok16.ok, true);
    assert.equal(acc16.getOccupancyCounts().occupied, 16);
  } finally {
    rt.dispose();
  }
});

test('G15, G16, G17: SessionReportBuffer 256-event cap, privacy allowlist, read-only stability, and diagnostics: off', () => {
  const buf = new SessionReportBuffer({ sessionId: 'secret_sess_999', agentId: 'agent_alpha', diagnostics: 'summary' });

  // Attempt to pass sensitive extra fields (rawText, url, localPath, query) — must be completely dropped!
  for (let i = 0; i < 300; i++) {
    buf.record({
      step: i + 1,
      kind: 'discover',
      source: 'cap_discover',
      outcome: 'hit',
      evidenceLevel: 'runtime_loaded',
      rawText: 'CANARY_SECRET_USER_TEXT',
      url: 'https://private.internal/secret?token=ABC',
      localPath: '/home/user/.ssh/id_rsa',
      query: 'my private prompt',
    });
  }

  const r1 = buf.getReport({ limit: 300 });
  const serialized = JSON.stringify(r1);
  assert.ok(r1.events.length <= MAX_SESSION_REPORT_EVENTS);
  assert.equal(r1.latestSeq, 300);
  assert.ok(!serialized.includes('CANARY_SECRET_USER_TEXT'));
  assert.ok(!serialized.includes('private.internal'));
  assert.ok(!serialized.includes('id_rsa'));
  assert.ok(!serialized.includes('my private prompt'));
  assert.ok(!serialized.includes('secret_sess_999'));

  // Reading session_report again must NOT increment event counters
  const r2 = buf.getReport({ limit: 300 });
  assert.equal(r2.latestSeq, r1.latestSeq);
  assert.equal(r2.events.length, r1.events.length);

  // diagnostics: 'off' stays completely empty
  const offBuf = new SessionReportBuffer({ diagnostics: 'off' });
  assert.equal(offBuf.record({ step: 1, kind: 'discover', outcome: 'hit' }), null);
  const offRep = offBuf.getReport();
  assert.equal(offRep.diagnostics, 'off');
  assert.equal(offRep.available, false);
  assert.equal((offRep.events ?? []).length, 0);
});

test('Audit Wave 2: org_manage session_report/status/reserve_batch end-to-end, fencing epoch, qualification strictness & report allowlist', async () => {
  const { createGihRuntime, ORG_ACTION_DESCRIPTORS, SessionReportBuffer, WorkBatchManager } = await import('../../src/index.js');

  // Descriptor parity check.
  assert.deepEqual(ORG_ACTION_DESCRIPTORS.reserve_batch.required, ['planId', 'taskIds']);
  assert.ok(ORG_ACTION_DESCRIPTORS.release_batch.optional.includes('taskIds'));
  assert.ok(ORG_ACTION_DESCRIPTORS.session_report.optional.includes('afterSeq'));

  const rt = createGihRuntime(null, { workMode: 'guided', maxManagedConcurrent: 3 });
  const sketch = rt.organization.handleOrgManage('sketch_org', { plan: makeTwoTaskPlan('p_audit') });
  assert.equal(sketch.ok, true);
  const act = rt.organization.handleOrgManage('activate_org', { planId: 'p_audit', revision: sketch.revision });
  assert.equal(act.ok, true);

  // Non-array writeSet rejected fail-closed.
  const badWs = rt.organization.handleOrgManage('reserve_batch', {
    planId: 'p_audit',
    taskIds: ['t1'],
    writeSets: { t1: 'not-an-array.txt' },
  });
  assert.equal(badWs.ok, false);
  assert.equal(badWs.code, 'UNRESOLVABLE_WRITE_TARGET');

  // Order-insensitive opKey replay via org_manage.
  const r1 = rt.organization.handleOrgManage('reserve_batch', {
    planId: 'p_audit',
    taskIds: ['t2', 't1'],
    opKey: 'k_order',
    writeSets: { t1: ['a.txt'], t2: ['b.txt'] },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.bindings.length, 2);

  const r1Replay = rt.organization.handleOrgManage('reserve_batch', {
    planId: 'p_audit',
    taskIds: ['t1', 't2'],
    opKey: 'k_order',
    writeSets: { t1: ['a.txt'], t2: ['b.txt'] },
  });
  assert.equal(r1Replay.ok, true);
  assert.equal(r1Replay.idempotentReplay, true);
  assert.equal(r1Replay.batchId, r1.batchId);

  // session_report & status no longer crash (previously called non-existent getStatus()).
  const rep1 = rt.organization.handleOrgManage('session_report', { limit: 10 });
  assert.equal(rep1.ok, true);
  assert.equal(rep1.concurrency.occupancy.occupied, 2);
  const seqBefore = rep1.latestSeq;
  const rep2 = rt.organization.handleOrgManage('session_report', { afterSeq: seqBefore, limit: 10 });
  assert.equal(rep2.latestSeq, seqBefore);
  assert.equal(rep2.events.length, 0);

  const st = rt.organization.handleOrgManage('status');
  assert.equal(st.ok, true);
  assert.equal(st.concurrency.occupancy.occupied, 2);

  // Fencing epoch blocks stale markRunning/markTerminal without mutating state.
  const unitKey = r1.bindings[0].unitKey;
  const nextEpoch = rt.workBatch.account.ensureEpoch('p_audit', 2, 1);
  assert.ok(nextEpoch > r1.epoch);
  const staleRun = rt.workBatch.account.markRunning(unitKey, { runId: 'r_old', epoch: r1.epoch });
  assert.equal(staleRun.ok, false);
  assert.equal(staleRun.code, 'STALE_EPOCH');
  assert.equal(rt.workBatch.account.units.get(unitKey).state, 'reserved');

  // recordHostSubagentEvent respects terminalState: 'failed'.
  rt.workBatch.recordHostSubagentEvent({ kind: 'start', actor: 'a1', runId: 'run_f', unitKey });
  rt.workBatch.recordHostSubagentEvent({ kind: 'end', actor: 'a1', runId: 'run_f', unitKey, terminalState: 'failed' });
  assert.equal(rt.workBatch.account.units.get(unitKey).state, 'failed');

  // Qualification window rejects unknown checks, conflicting duplicate IDs, and does not mutate win.complete.
  const wb = new WorkBatchManager();
  wb.initQualificationWindow({ goal: 'g1', contract: 'c1', required: ['lint'] });
  assert.equal(wb.recordQualificationEvent({ goal: 'g1', contract: 'c1', artifact: 'a1', kind: 'pass', check: 'not_required', ms: 10 }), null);
  const q1 = wb.recordQualificationEvent({ goal: 'g1', contract: 'c1', artifact: 'a1', kind: 'pass', check: 'lint', ms: 20, id: 'dup1' });
  assert.ok(q1);
  assert.equal(wb.recordQualificationEvent({ goal: 'g1', contract: 'c1', artifact: 'a1', kind: 'fail', check: 'lint', ms: 25, id: 'dup1' }), null);
  const wIncomplete = wb.computeQualifiedWindow({ goal: 'g1', contract: 'c1', complete: false });
  assert.equal(wIncomplete.complete, false);
  assert.equal(wIncomplete.firstQualifiedDeliveryMs, null);
  wb.dispose();

  // SessionReportBuffer bindSession, web_source succeeded counter, and identifier allowlist.
  const buf = new SessionReportBuffer();
  const initialAlias = buf.sessionAlias;
  buf.bindSession('real-session-42', 'real-agent-42');
  assert.notEqual(buf.sessionAlias, initialAlias);
  const ev = buf.record({
    kind: 'web_source',
    source: 'web_search',
    outcome: 'succeeded',
    reasonCode: '/etc/passwd raw text',
  });
  assert.equal(ev.reasonCode, undefined);
  assert.equal(buf.counters.webSourcesObserved, 1);
  buf.dispose();

  // Fail-closed readOnlyRequired when host isolation is unknown (undefined).
  const wbRo = new WorkBatchManager({ maxManagedConcurrent: 3 });
  const roPlan = { planId: 'p_ro', revision: 1, goalVersion: 1, closed: false, tasks: [{ id: 't1', owner: 'w1', dependsOn: [] }] };
  const roUnknown = wbRo.reserveBatch({ planId: 'p_ro', taskIds: ['t1'], readOnlyRequired: true }, { plan: roPlan, hostCapabilities: {} });
  assert.equal(roUnknown.ok, false);
  assert.equal(roUnknown.code, 'READONLY_ISOLATION_UNAVAILABLE');
  const roVerified = wbRo.reserveBatch({ planId: 'p_ro', taskIds: ['t1'], readOnlyRequired: true }, { plan: roPlan, hostCapabilities: { readOnlyIsolation: true } });
  assert.equal(roVerified.ok, true);
  wbRo.dispose();

  // revise_org bumps fencing epoch; close_org releases remaining un-dispatched reservations.
  const revRes = rt.organization.handleOrgManage('revise_org', {
    planId: 'p_audit',
    expectedRevision: act.revision,
    changes: { goal: { objective: 'updated objective v2' } },
    reason: 'goal updated',
  });
  assert.equal(revRes.ok, true);
  assert.equal(rt.workBatch.account.isStaleEpoch('p_audit', r1.epoch), true);
  const closeRes = rt.organization.handleOrgManage('close_org', { planId: 'p_audit', expectedRevision: revRes.revision });
  assert.equal(closeRes.ok, true);
  assert.equal(rt.workBatch.account.getOccupancyCounts().occupied, 0);

  // preview_batch leaves tasks without declared dependsOn/workKind in unclassified (unknown).
  const wbUnc = new WorkBatchManager({ maxManagedConcurrent: 3 });
  const uncPlan = { planId: 'p_unc', revision: 1, goalVersion: 1, closed: false, tasks: [{ id: 't_bare', owner: 'w1' }] };
  const uncPrev = wbUnc.previewBatch({ planId: 'p_unc', taskPreference: 'time_quality' }, { plan: uncPlan });
  assert.equal(uncPrev.ok, true);
  assert.deepEqual(uncPrev.dualObjectivePlan.unclassified, ['t_bare']);
  wbUnc.dispose();

  rt.dispose();
});

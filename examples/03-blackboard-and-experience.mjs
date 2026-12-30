/**
 * Demo 03: Stigmergy CAS Blackboard, Parallel Fan-out, Cold-Start Cross-Verification,
 * Topology Snapshot/Rollback, and Dual-Layer Experience Store.
 */

import assert from 'node:assert/strict';
import { createStandaloneHost, createGihRuntime } from '../src/index.js';

const ctx = createStandaloneHost();
const runtime = createGihRuntime(ctx, { guardMode: 'exploratory' });

try {
  // 1. Write task to shared stigmergy blackboard & test atomic CAS claim
  await ctx.tools.execute('org_manage', {
    action: 'blackboard_write',
    params: { key: 'task:audit-deps', value: { repo: 'gih-dsh', target: 'zero-deps' }, owner: 'coordinator' },
  });
  const claim1 = await ctx.tools.execute('org_manage', {
    action: 'blackboard_claim',
    params: { key: 'task:audit-deps', owner: 'worker-alpha' },
  });
  const claim2 = await ctx.tools.execute('org_manage', {
    action: 'blackboard_claim',
    params: { key: 'task:audit-deps', owner: 'worker-beta' },
  });
  assert.equal(claim1.ok, true);
  assert.equal(claim2.conflict, true);
  console.log('=== [Demo 03] CAS Blackboard ===');
  console.log({ workerAlphaClaim: claim1.ok, workerBetaConflict: claim2.conflict });

  // 2. Parallel fan-out across independent dimensions
  const fanout = await runtime.orchestrator.parallelFanout({
    tasks: [
      { id: 'w1', role: 'catalog-checker', run: async () => ({ capabilities: runtime.registry.list().length }) },
      { id: 'w2', role: 'knowledge-checker', run: async () => ({ entries: runtime.knowledge.entries.size }) },
    ],
  });
  assert.equal(fanout.ok, true);
  console.log('\n=== Parallel Fan-Out ===');
  console.log({ ok: fanout.ok, succeeded: fanout.succeeded, results: fanout.results });

  // 3. Cold-start independent cross-verification (strips generator reasoning chain)
  const verified = await runtime.orchestrator.crossVerify({
    originalTask: '确认 GIH-DSH 核心运行时是否存在外部 npm 依赖',
    candidateOutput: { zeroRuntimeDependencies: true },
    verifier: async (payload) => ({
      isolatedColdStart: payload.isolatedColdStart,
      accepted: payload.candidateOutput.zeroRuntimeDependencies === true,
    }),
  });
  assert.equal(verified.isolatedColdStart, true);
  console.log('\n=== Cold-Start Cross-Verification ===');
  console.log(verified);

  // 4. Topology snapshot, mutation, diff & rollback
  const snap = await ctx.tools.execute('org_manage', { action: 'snapshot' });
  await ctx.tools.execute('org_manage', {
    action: 'add_node',
    params: { id: 'sub-researcher', kind: 'subagent', role: 'researcher', depth: 1 },
  });
  const diff = await ctx.tools.execute('org_manage', {
    action: 'diff',
    params: { snapshot_id: snap.snapshot.snapshot_id },
  });
  const rollback = await ctx.tools.execute('org_manage', {
    action: 'rollback_topology',
    params: { snapshot_id: snap.snapshot.snapshot_id },
  });
  assert.equal(diff.node_count_delta, 1);
  assert.equal(rollback.ok, true);
  assert.equal(rollback.restored, snap.snapshot.snapshot_id);
  console.log('\n=== Topology Snapshot / Diff / Rollback ===');
  console.log({ nodeDeltaBeforeRollback: diff.node_count_delta, restored: rollback.restored, warning: rollback.warning });

  // 5. Dual-layer experience store (immutable trace + unverified hypothesis)
  const trace = runtime.experience.recordTrace({
    capabilityId: 'cap_discover',
    action: '{"query":"duckdb"}',
    observedResult: 'matched 3 capabilities',
    ok: true,
  });
  const exp = await ctx.tools.execute('exp_record', {
    taskContext: '本地分析数据库能力检索',
    capabilityId: 'cap_discover',
    actionDescription: '使用英文+中文关键词检索 DuckDB',
    observedResultDescription: '命中 mcp-server-duckdb 等 3 项能力',
    interpretationDescription: '双语关键词组合有助于提升跨生态能力召回率',
    traceIds: [trace.trace_id],
  });
  assert.equal(exp.interpretation.status, 'unverified_hypothesis');
  console.log('\n=== Dual-Layer Experience Store ===');
  console.log({
    trace_id: trace.trace_id,
    experience_id: exp.experience_id,
    status: exp.interpretation.status,
  });
} finally {
  runtime.dispose();
}

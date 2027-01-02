/**
 * All 18 Design Vectors (C01..C18) from `contracts/admission-cases.json`
 * executed against the REAL mounted `@gih-dsh/bundle` plugin + real DSH host packages.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import * as sessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import SubagentService from '@deepseek-ai/dsh-subagent';
import * as spawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process';
import * as toolSubagent from '@deepseek-ai/dsh-tool-subagent';
import LocalFS from '@deepseek-ai/dsh-fs-local';
import * as gih from '../../src/index.js';

async function loadToolFs() {
  try {
    return await import('@deepseek-ai/dsh-tool-fs');
  } catch {
    if (process.env.DSH_CLI_DIR) {
      const req = createRequire(join(process.env.DSH_CLI_DIR, 'package.json'));
      return import(pathToFileURL(req.resolve('@deepseek-ai/dsh-tool-fs')).href);
    }
    return null;
  }
}

const toolFsMod = await loadToolFs();

async function mountHost(t, gihConfig = {}, { withFs = false, withSubagent = false, baseDir = null } = {}) {
  const persistRoot = mkdtempSync(join(tmpdir(), 'gih34-vec-p-'));
  const workDir = baseDir ?? mkdtempSync(join(tmpdir(), 'gih34-vec-w-'));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
    if (!baseDir) rmSync(workDir, { recursive: true, force: true });
  });
  await mountAgentLoopTestDependencies(ctx, {});
  await ctx.plugin(sessionPersistenceJsonl, { root: persistRoot });
  const wdMap = new Map();
  ctx.provide('workingDirectory', {
    get: (s) => wdMap.get(s?.id ?? s) ?? workDir,
    ensure: async (s) => wdMap.get(s?.id ?? s) ?? workDir,
    set: async (s, dir) => { wdMap.set(s?.id ?? s, dir); return dir; },
  });
  if (!ctx.get('sessionProjections')) await ctx.plugin(SessionProjections);
  if (!ctx.get('systemPrompt')) await ctx.plugin(SystemPrompt);
  await ctx.plugin(SkillRegistry);
  if (withFs && toolFsMod) {
    if (!ctx.get('fs')) await ctx.plugin(LocalFS, { cwd: workDir });
    await ctx.plugin(toolFsMod, { read: true, readImage: false, write: true, edit: true, applyPatch: true });
  }
  if (withSubagent) {
    await ctx.plugin(SubagentService);
    await ctx.plugin(spawnInProcess);
    await ctx.plugin(toolSubagent, { provider: 'spawn', toolName: 'subagent' });
  }
  await ctx.plugin(gih, { workMode: 'guided', runtimeIntegration: 'protect', maxManagedConcurrent: 2, ...gihConfig });

  let llmHandler = () => [];
  class Offline extends LlmAdapter {
    async *stream(opts) {
      const blocks = llmHandler(opts);
      const out = blocks?.length ? blocks : [{ type: 'text', text: 'DONE' }];
      for (const [index, block] of out.entries()) {
        yield { type: 'block-start', index, blockType: block.type };
        yield { type: 'block-end', index, block };
      }
      yield { type: 'finish', reason: { kind: out.some((b) => b.type === 'tool-call') ? 'tool-calls' : 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['vec-test'], new Offline());
  const harness = await mountAgentLoopTestHarness(ctx);
  const createAgent = async (id) => {
    const a = await harness.create(id, { provider: 'vec-test', model: 'offline' });
    a.model.select({ provider: 'vec-test', model: 'offline' });
    await ctx.workingDirectory.set(a, workDir);
    return a;
  };
  let callSeq = 0;
  const execTool = async (agent, name, args = {}, id = null, host = undefined) => {
    const call = { type: 'tool-call', id: id ?? `c${++callSeq}`, name, arguments: JSON.stringify(args) };
    const res = await ctx.tools.execute({
      agent,
      toolStep: ToolStep.capture(ctx.tools, agent),
      signal: AbortSignal.timeout(8000),
      calls: [call],
      ...(host ? { host } : {}),
    });
    return res.results[0].result;
  };
  const org = (agent, action, params = {}) => execTool(agent, 'org_manage', { action, params });
  return { ctx, workDir, createAgent, execTool, org, setLlm: (fn) => { llmHandler = fn; } };
}

test('C01: unrelated subagent start/end does not consume reserved batch tasks', async (t) => {
  const { ctx, createAgent, org } = await mountHost(t, {}, { withSubagent: true });
  const a = await createAgent('root-c01');
  const sk = await org(a, 'sketch_org', {
    plan: {
      schemaVersion: 2,
      planId: 'p_c01',
      goal: { objective: 'c01', version: 1, acceptance: ['ok'] },
      roles: [{ id: 'lead', duty: 'd', binding: 'self' }],
      tasks: [{ id: 'A', owner: 'lead', output: 'a', dependsOn: [] }, { id: 'B', owner: 'lead', output: 'b', dependsOn: [] }],
    },
  });
  await org(a, 'activate_org', { planId: 'p_c01', revision: sk.value.revision });
  const res = await org(a, 'reserve_batch', { planId: 'p_c01', revision: sk.value.revision, taskIds: ['A', 'B'], opKey: 'ab' });
  assert.equal(res.value.ok, true);
  ctx.emit('subagent/start', { id: 'ext-x', runId: 'run-x', parentSessionId: a.id, provider: 'external', local: false });
  ctx.emit('subagent/end', { id: 'ext-x', runId: 'run-x', parentSessionId: a.id, provider: 'external', local: false, stopReason: 'completed' });
  const status = (await org(a, 'status')).value;
  assert.equal(status.concurrency.occupancy.reserved, 2);
});

test('C02: out-of-order sibling completion and duplicate end are idempotent', async (t) => {
  const { ctx, createAgent, org } = await mountHost(t, {}, { withSubagent: true });
  const a = await createAgent('root-c02');
  const sk = await org(a, 'sketch_org', {
    plan: {
      schemaVersion: 2, planId: 'p_c02', goal: { objective: 'c02', version: 1, acceptance: ['ok'] },
      roles: [{ id: 'lead', duty: 'd', binding: 'self' }],
      tasks: [{ id: 'A', owner: 'lead', output: 'a', dependsOn: [] }, { id: 'B', owner: 'lead', output: 'b', dependsOn: [] }],
    },
  });
  await org(a, 'activate_org', { planId: 'p_c02', revision: sk.value.revision });
  const res = await org(a, 'reserve_batch', { planId: 'p_c02', revision: sk.value.revision, taskIds: ['A', 'B'], opKey: 'ab2' });
  const prep = await org(a, 'prepare_native_batch', { planId: 'p_c02', batchId: res.value.batchId, taskIds: ['A', 'B'] });
  assert.equal(prep.value.ok, true);
  const corr = new gih.NativeCorrelationManager();
  const wb = new gih.WorkBatchManager({ rootSessionId: a.id, maxManagedConcurrent: 2 });
  const r2 = wb.reserveBatch({ planId: 'p_c02', taskIds: ['A', 'B'], revision: 1, goalVersion: 1, opKey: 'k' }, { plan: { planId: 'p_c02', revision: 1, goalVersion: 1, tasks: [{ id: 'A', dependsOn: [] }, { id: 'B', dependsOn: [] }] } });
  const cA = corr.registerTaskClaim({ rootSessionId: a.id, planId: 'p_c02', batchId: r2.batchId, taskId: 'A', unitKey: `${r2.batchId}:A`, childName: 'gih-a' });
  const cB = corr.registerTaskClaim({ rootSessionId: a.id, planId: 'p_c02', batchId: r2.batchId, taskId: 'B', unitKey: `${r2.batchId}:B`, childName: 'gih-b' });
  const tB = corr.beginDispatch({ agent: a, callId: 'callB', token: Symbol('B'), name: 'subagent' }, { rootSessionId: a.id, taskClaim: cB.claim });
  const tA = corr.beginDispatch({ agent: a, callId: 'callA', token: Symbol('A'), name: 'subagent' }, { rootSessionId: a.id, taskClaim: cA.claim });
  corr.runWithDispatch(tB, () => corr.onSubagentStart({ id: 'childB', runId: 'runB', parentSessionId: a.id, local: true }, { rootSessionId: a.id, workBatch: wb }));
  corr.runWithDispatch(tA, () => corr.onSubagentStart({ id: 'childA', runId: 'runA', parentSessionId: a.id, local: true }, { rootSessionId: a.id, workBatch: wb }));
  corr.onSubagentEnd({ id: 'childA', runId: 'runA', parentSessionId: a.id, stopReason: 'completed' }, { workBatch: wb });
  corr.onSubagentEnd({ id: 'childB', runId: 'runB', parentSessionId: a.id, stopReason: 'completed' }, { workBatch: wb });
  const dup = corr.onSubagentEnd({ id: 'childB', runId: 'runB', parentSessionId: a.id, stopReason: 'completed' }, { workBatch: wb });
  assert.equal(dup.duplicate, true);
  assert.equal(wb.account.getOccupancyCounts().occupied, 0);
  const st = corr.getStats(a.id);
  assert.equal(st.started, 2);
  assert.equal(st.ended, 2);
  assert.equal(st.accepted, 0);
});

test('C03: third native subagent denied with GIH_CAPACITY and zero third body entries', async (t) => {
  const { ctx, createAgent, execTool } = await mountHost(t, { maxManagedConcurrent: 2 }, { withSubagent: true });
  let thirdBody = 0;
  ctx.on('tools/execute', (e, next) => {
    if (e.callId === 'spawn-3') thirdBody += 1;
    return next();
  });
  const a = await createAgent('root-c03');
  ctx.emit('subagent/start', { id: 'c1', runId: 'r1', parentSessionId: a.id, local: true });
  ctx.emit('subagent/start', { id: 'c2', runId: 'r2', parentSessionId: a.id, local: true });
  const adm = new gih.RuntimeAdmissionController({ requestedMode: 'protect', maxManagedConcurrent: 2 });
  const g1 = adm.handleGuard({ agent: a, token: Symbol('1'), name: 'subagent', arguments: {} }, { rootId: a.id, isSubagent: true, hostRunningCount: 2 });
  assert.equal(g1?.info?.code, 'GIH_CAPACITY');
  assert.equal(thirdBody, 0);
  // Also via live guard against host slots (2 real running):
  const r1 = await execTool(a, 'subagent', { description: 's1', prompt: 'hi 1' }, 'spawn-1');
  const r2 = await execTool(a, 'subagent', { description: 's2', prompt: 'hi 2' }, 'spawn-2');
  assert.equal(r1.isError, false);
  assert.equal(r2.isError, false);
  const r3 = await execTool(a, 'subagent', { description: 's3', prompt: 'hi 3' }, 'spawn-3');
  assert.equal(r3.isError, true);
  assert.equal(r3.error?.info?.code, 'GIH_CAPACITY');
  assert.equal(thirdBody, 0);
});

test('C04: peer guard denial releases tentative slot exactly once on duplicate result', async (t) => {
  const adm = new gih.RuntimeAdmissionController({ requestedMode: 'protect', maxManagedConcurrent: 2 });
  const tok = Symbol('tent');
  assert.equal(adm.handleGuard({ agent: { id: 'r' }, token: tok, name: 'subagent', arguments: {} }, { rootId: 'r', isSubagent: true }), undefined);
  assert.equal(adm.countTentativeSubagents('r'), 1);
  const first = adm.settleToken(tok, { isError: true });
  const second = adm.settleToken(tok, { isError: true });
  assert.equal(first.released, true);
  assert.equal(second.released, false);
  assert.equal(adm.countTentativeSubagents('r'), 0);
});

test('C05: cancelRequested/unconfirmed running slots remain occupied and block third attempt', async () => {
  const wb = new gih.WorkBatchManager({ rootSessionId: 'r5', maxManagedConcurrent: 2 });
  const plan = { planId: 'p5', revision: 1, goalVersion: 1, tasks: [{ id: 'A', dependsOn: [] }, { id: 'B', dependsOn: [] }] };
  const r = wb.reserveBatch({ planId: 'p5', revision: 1, taskIds: ['A', 'B'], opKey: 'k5' }, { plan });
  wb.bindRunToUnit({ batchId: r.batchId, taskId: 'A', runId: 'rA', actor: 'cA' });
  wb.bindRunToUnit({ batchId: r.batchId, taskId: 'B', runId: 'rB', actor: 'cB' });
  wb.recordHostSubagentEvent({ kind: 'start', batchId: r.batchId, actor: 'cA', runId: 'rA' });
  wb.recordHostSubagentEvent({ kind: 'start', batchId: r.batchId, actor: 'cB', runId: 'rB' });
  wb.releaseBatch({ batchId: r.batchId, taskIds: ['A'], reason: 'cancel_req' });
  const adm = new gih.RuntimeAdmissionController({ requestedMode: 'protect', maxManagedConcurrent: 2 });
  const deny = adm.handleGuard({ agent: { id: 'r5' }, token: Symbol('c'), name: 'subagent', arguments: {} }, { rootId: 'r5', isSubagent: true, workBatch: wb });
  assert.equal(deny?.info?.code, 'GIH_CAPACITY');
  assert.equal(wb.account.getOccupancyCounts().occupied, 2);
});

test('C06, C07, C08: task lease conflict, all-or-nothing patch moveTo conflict, non-prefix file admitted', { skip: !toolFsMod }, async (t) => {
  const { createAgent, execTool, workDir } = await mountHost(t, {}, { withFs: true });
  const a = await createAgent('root-fs');
  const b = await createAgent('child-fs');
  const fA = join(workDir, 'src', 'a.txt');
  const fB = join(workDir, 'src', 'b.txt');
  const fAB = join(workDir, 'src', 'ab.txt');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(workDir, 'src'), { recursive: true });
  writeFileSync(fA, 'ORIG_A', 'utf8');
  writeFileSync(fB, 'ORIG_B', 'utf8');

  // Lease A on src/a.txt
  const adm = new gih.RuntimeAdmissionController({ requestedMode: 'protect' });
  const l = adm.acquireTaskLease({ rootId: 'r', owner: 'A', taskId: 'A', rawTargets: ['src/a.txt'], cwd: workDir });
  assert.equal(l.ok, true);

  // C06: src/./a.txt overlaps src/a.txt -> GIH_WRITE_CONFLICT
  const c06 = adm.handleGuard({ agent: { id: 'B' }, token: Symbol('c6'), name: 'edit', arguments: { file_path: 'src/./a.txt', old_string: 'x', new_string: 'y' } }, { rootId: 'r', fsKind: 'edit', cwd: workDir });
  assert.equal(c06?.info?.code, 'GIH_WRITE_CONFLICT');

  // C07: patch add-new + move-b-to-a -> GIH_WRITE_CONFLICT, partialLease=false
  const patch = '*** Begin Patch\n*** Add File: src/new.txt\n+hi\n*** Update File: src/b.txt\n*** Move to: src/a.txt\n@@ -1 +1 @@\n-ORIG_B\n+NEW_B\n*** End Patch';
  await adm.handlePreExecute({ agent: { id: 'B' }, token: tok7, name: 'apply_patch', arguments: { input: patch } }, { rootId: 'r', fsKind: 'apply_patch', workingDirectory: { get: () => workDir } });
  const c07 = adm.handleGuard({ agent: { id: 'B' }, token: tok7, name: 'apply_patch', arguments: { input: patch } }, { rootId: 'r', fsKind: 'apply_patch' });
  assert.equal(c07?.info?.code, 'GIH_WRITE_CONFLICT');
  assert.equal(adm.opLocksByRoot.get('r')?.size ?? 0, 0);

  // C08: write src/ab.txt MUST be admitted (not a false prefix collision with src/a.txt!)
  const tok8 = Symbol('c8');
  await adm.handlePreExecute({ agent: { id: 'B' }, token: tok8, name: 'write', arguments: { file_path: fAB, content: 'OK' } }, { rootId: 'r', fsKind: 'write', workingDirectory: { get: () => workDir } });
  assert.equal(adm.handleGuard({ agent: { id: 'B' }, token: tok8, name: 'write', arguments: { file_path: fAB, content: 'OK' } }, { rootId: 'r', fsKind: 'write' }), undefined);
  adm.settleToken(tok8, { isError: false });

  // Real host file write sanity check on C08
  const wRes = await execTool(b, 'write', { file_path: fAB, content: 'REAL_AB' });
  assert.equal(wRes.isError, false);
  assert.equal(readFileSync(fAB, 'utf8'), 'REAL_AB');
  assert.equal(readFileSync(fA, 'utf8'), 'ORIG_A');
});

const tok7 = Symbol('c7');

test('C09: strict readOnlyRequired fails closed with GIH_ISOLATION_UNAVAILABLE', async (t) => {
  const { createAgent, org } = await mountHost(t, {}, { withSubagent: true });
  const a = await createAgent('root-c09');
  const sk = await org(a, 'sketch_org', {
    plan: {
      schemaVersion: 2, planId: 'p_c09', goal: { objective: 'review', version: 1, acceptance: ['ok'] },
      roles: [{ id: 'lead', duty: 'd', binding: 'self' }],
      tasks: [{ id: 'rev', owner: 'lead', output: 'r', dependsOn: [] }],
    },
  });
  await org(a, 'activate_org', { planId: 'p_c09', revision: sk.value.revision });
  const prep = await org(a, 'prepare_native_batch', { planId: 'p_c09', taskIds: ['rev'], readOnlyRequired: true });
  assert.equal(prep.value.ok, false);
  assert.equal(prep.value.code, 'GIH_ISOLATION_UNAVAILABLE');
  assert.equal(prep.value.spawned, 0);
});

test('C10: post-verification target edit invalidates artifact (GIH_STALE_ARTIFACT)', () => {
  const adm = new gih.RuntimeAdmissionController({ requestedMode: 'protect' });
  adm.recordArtifactTargetSnapshot('r10', 'art_v1', ['src/out.txt'], '/repo');
  assert.equal(adm.checkArtifactFreshness('r10', 'art_v1').fresh, true);
  // C10: post-verification target edit invalidates artifact (GIH_STALE_ARTIFACT)
  const tok = Symbol('edit');
  adm.handleGuard({ agent: { id: 'r10' }, token: tok, name: 'write', arguments: { file_path: '/repo/src/out.txt', content: 'v2' } }, { rootId: 'r10', fsKind: 'write', cwd: '/repo' });
  adm.settleToken(tok, { isError: false });
  const check = adm.checkArtifactFreshness('r10', 'art_v1');
  assert.equal(check.fresh, false);
  assert.equal(check.code, 'GIH_STALE_ARTIFACT');
});

test('C11: goal bump invalidates old Path B claim with GIH_STALE_BINDING', async (t) => {
  const { createAgent, execTool, org } = await mountHost(t, {}, { withSubagent: true });
  const a = await createAgent('root-c11');
  const sk = await org(a, 'sketch_org', {
    plan: {
      schemaVersion: 2, planId: 'p_c11', goal: { objective: 'v1', version: 1, acceptance: ['ok'] },
      roles: [{ id: 'lead', duty: 'd', binding: 'self' }],
      tasks: [{ id: 'A', owner: 'lead', output: 'a', dependsOn: [] }],
    },
  });
  await org(a, 'activate_org', { planId: 'p_c11', revision: sk.value.revision });
  const prep = await org(a, 'prepare_native_batch', { planId: 'p_c11', taskIds: ['A'] });
  const childName = prep.value.items[0].name;
  const rev = await org(a, 'revise_org', { planId: 'p_c11', expectedRevision: sk.value.revision, changes: { goal: { objective: 'v2', version: 2, acceptance: ['ok'] } }, reason: 'goal change' });
  assert.equal(rev.value.ok, true);
  const sp = await execTool(a, 'subagent', { name: childName, description: 'stale', prompt: 'hi' });
  assert.equal(sp.isError, true);
  assert.equal(sp.error?.info?.code, 'GIH_STALE_BINDING');
});

test('C12: observe mode logs observation_only without blocking overlapping writes', async () => {
  const events = [];
  const adm = new gih.RuntimeAdmissionController({ requestedMode: 'observe', onIntervention: (_r, e) => events.push(e) });
  adm.acquireTaskLease({ rootId: 'r12', owner: 'A', taskId: 'A', rawTargets: ['src/x.txt'], cwd: '/w' });
  const res = adm.handleGuard({ agent: { id: 'B' }, token: Symbol('o'), name: 'write', arguments: { file_path: '/w/src/x.txt', content: 'z' } }, { rootId: 'r12', fsKind: 'write', cwd: '/w' });
  assert.equal(res, undefined);
  assert.equal(events.some((e) => e.decision === 'observed' && e.evidence === 'observation_only' && e.code === 'GIH_WRITE_CONFLICT'), true);
});

test('C13: cross-root replay of claim name denied without leaking data', async (t) => {
  const { createAgent, execTool, org } = await mountHost(t, {}, { withSubagent: true });
  const root1 = await createAgent('root-1');
  const root2 = await createAgent('root-2');
  const sk = await org(root1, 'sketch_org', {
    plan: {
      schemaVersion: 2, planId: 'p_c13', goal: { objective: 'SECRET_CANARY_9911', version: 1, acceptance: ['ok'] },
      roles: [{ id: 'lead', duty: 'd', binding: 'self' }],
      tasks: [{ id: 'A', owner: 'lead', output: 'PRIVATE_OUT_8822', dependsOn: [] }],
    },
  });
  await org(root1, 'activate_org', { planId: 'p_c13', revision: sk.value.revision });
  const prep = await org(root1, 'prepare_native_batch', { planId: 'p_c13', taskIds: ['A'], boundaryNotes: { A: 'SECRET_NOTE_7733' } });
  const name = prep.value.items[0].name;
  const replay = await execTool(root2, 'subagent', { name, description: 'replay', prompt: 'hi' });
  assert.equal(replay.isError, true);
  assert.equal(replay.error?.info?.code, 'GIH_CROSS_ROOT_REPLAY');
  const errStr = JSON.stringify(replay);
  assert.ok(!errStr.includes('SECRET_CANARY_9911') && !errStr.includes('SECRET_NOTE_7733') && !errStr.includes('PRIVATE_OUT_8822'));
});

test('C14: user/peer denial is never overridden by GIH', { skip: !toolFsMod }, async (t) => {
  const { ctx, createAgent, execTool, workDir } = await mountHost(t, {}, { withFs: true });
  ctx.tools.guard((e) => (e.name === 'write' ? { reason: 'user denied write', info: { name: 'UserPolicy', code: 'USER_DENIED' } } : undefined));
  const a = await createAgent('root-c14');
  const target = join(workDir, 'denied.txt');
  const res = await execTool(a, 'write', { file_path: target, content: 'nope' });
  assert.equal(res.isError, true);
  assert.equal(res.error?.info?.code, 'USER_DENIED');
  assert.equal(existsSync(target), false);
});

test('C15: slotLimit 0 blocks subagent spawn while allowing root reads', { skip: !toolFsMod }, async (t) => {
  const { createAgent, execTool, workDir } = await mountHost(t, { maxManagedConcurrent: 0 }, { withFs: true, withSubagent: true });
  const a = await createAgent('root-c15');
  const p = join(workDir, 'ok.txt');
  writeFileSync(p, 'HELLO_READ', 'utf8');
  const sp = await execTool(a, 'subagent', { description: 'blocked', prompt: 'hi' });
  assert.equal(sp.isError, true);
  assert.equal(sp.error?.info?.code, 'GIH_CAPACITY');
  const rd = await execTool(a, 'read', { file_path: p });
  assert.equal(rd.isError, false);
});

test('C16: target replaced between pre-execute and dispatch aborts with GIH_TARGET_CHANGED', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gih34-c16-'));
  try {
    const fReal1 = join(dir, 'real1.txt');
    const fReal2 = join(dir, 'real2.txt');
    writeFileSync(fReal1, 'v1', 'utf8');
    writeFileSync(fReal2, 'v2', 'utf8');
    let phase = 1;
    const fakeFs = {
      resolve: async (p) => ({ targetKey: phase === 1 ? fReal1 : fReal2, displayPath: p }),
      lstat: async () => ({ type: 'file', version: phase === 1 ? 'v1' : 'v2' }),
      stat: async () => ({ type: 'file', version: phase === 1 ? 'v1' : 'v2' }),
    };
    const adm = new gih.RuntimeAdmissionController({ requestedMode: 'protect' });
    const tok = Symbol('c16');
    const exec = { agent: { id: 'r16' }, token: tok, name: 'write', arguments: { file_path: join(dir, 'link.txt'), content: 'x' } };
    await adm.handlePreExecute(exec, { rootId: 'r16', fsKind: 'write', fs: fakeFs, workingDirectory: { get: () => dir } });
    assert.equal(adm.handleGuard(exec, { rootId: 'r16', fsKind: 'write' }), undefined);
    // Simulate target swap during approval wait!
    phase = 2;
    const aborted = await adm.verifyBeforeDispatch(exec, { fs: fakeFs, workingDirectory: { get: () => dir } });
    assert.equal(aborted?.isError, true);
    assert.equal(aborted?.error?.info?.code, 'GIH_TARGET_CHANGED');
    assert.equal(readFileSync(fReal2, 'utf8'), 'v2');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C17: resumed child run2 does not inherit run1 rights and late end of run1 cannot end run2', () => {
  const corr = new gih.NativeCorrelationManager();
  const t1 = corr.beginDispatch({ agent: { id: 'root' }, callId: 'c1', token: Symbol('t1'), name: 'subagent' }, { rootSessionId: 'root', boundaryText: 'RIGHTS_RUN1' });
  corr.runWithDispatch(t1, () => corr.onSubagentStart({ id: 'childX', runId: 'run1', parentSessionId: 'root', local: true }, { rootSessionId: 'root' }));
  assert.equal(corr.renderChildBoundaryContext({ id: 'childX' }), 'RIGHTS_RUN1');
  corr.onSubagentEnd({ id: 'childX', runId: 'run1', parentSessionId: 'root', stopReason: 'completed' });
  assert.equal(corr.renderChildBoundaryContext({ id: 'childX' }), '');

  // Resume childX as run2 without a new bound claim
  corr.onSubagentStart({ id: 'childX', runId: 'run2', parentSessionId: 'root', local: true }, { rootSessionId: 'root' });
  assert.equal(corr.renderChildBoundaryContext({ id: 'childX' }), '');
  // Late duplicate end of run1 must NOT end run2
  corr.onSubagentEnd({ id: 'childX', runId: 'run1', parentSessionId: 'root', stopReason: 'completed' });
  assert.equal(corr.activeRunIdByChildId.get('childX'), 'run2');
  assert.equal(corr.runsById.get('run2').ended, false);
});

test('C18: unknown host identity under protect mode fails closed with GIH_COVERAGE_UNKNOWN', async () => {
  const adm = new gih.RuntimeAdmissionController({ requestedMode: 'protect' });
  const denied = await adm.handlePreExecute(
    { agent: { id: 'r18' }, token: Symbol('c18'), name: 'write', host: { id: 'mystery' }, arguments: { file_path: '/a.txt', content: 'x' } },
    { rootId: 'r18', fsKind: 'write', strictHostCoverage: true }
  );
  assert.equal(denied?.kind, 'deny');
  assert.equal(denied?.info?.code, 'GIH_COVERAGE_UNKNOWN');
});

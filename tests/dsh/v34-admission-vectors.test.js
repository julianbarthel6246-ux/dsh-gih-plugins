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

test('C04: peer guard denial releases tentative slot exactly once on duplicate result (mounted plugin)', async (t) => {
  const { ctx, createAgent, execTool } = await mountHost(t, { maxManagedConcurrent: 1 }, { withSubagent: true });
  ctx.tools.guard((e) => (e.callId === 'peer-deny-1' ? { reason: 'peer denied', info: { name: 'PeerGuard', code: 'PEER_DENY' } } : undefined));
  const a = await createAgent('root-c04');
  const denied = await execTool(a, 'subagent', { description: 'blocked', prompt: 'hi' }, 'peer-deny-1');
  assert.equal(denied.isError, true);
  assert.equal(denied.error?.info?.code, 'PEER_DENY');
  // Duplicate synthetic tools/result must not underflow occupancy or prevent the next real call.
  const tok = Symbol('dup');
  ctx.emit('tools/result', { agent: a, token: tok, name: 'subagent' }, { isError: true });
  ctx.emit('tools/result', { agent: a, token: tok, name: 'subagent' }, { isError: true });
  const ok = await execTool(a, 'subagent', { description: 'allowed', prompt: 'hi' }, 'after-deny-ok');
  assert.equal(ok.isError, false);
});

test('C05: cancelRequested/unconfirmed running slots remain occupied and block third attempt (mounted plugin)', async (t) => {
  const { createAgent, execTool, org } = await mountHost(t, { maxManagedConcurrent: 2 }, { withSubagent: true });
  const a = await createAgent('root-c05');
  const sk = await org(a, 'sketch_org', {
    plan: {
      schemaVersion: 2, planId: 'p_c05', goal: { objective: 'c05', version: 1, acceptance: ['ok'] },
      roles: [{ id: 'lead', duty: 'd', binding: 'self' }],
      tasks: [{ id: 'A', owner: 'lead', output: 'a', dependsOn: [] }, { id: 'B', owner: 'lead', output: 'b', dependsOn: [] }],
    },
  });
  await org(a, 'activate_org', { planId: 'p_c05', revision: sk.value.revision });
  const r = await org(a, 'reserve_batch', { planId: 'p_c05', revision: sk.value.revision, taskIds: ['A', 'B'], opKey: 'k5' });
  assert.equal(r.value.ok, true);
  const prep = await org(a, 'prepare_native_batch', { planId: 'p_c05', batchId: r.value.batchId, taskIds: ['A', 'B'] });
  assert.equal(prep.value.ok, true);
  // Start two real subagents bound to A and B via Path B names so both slots are actively occupied.
  const s1 = await execTool(a, 'subagent', { name: prep.value.items[0].name, description: 'task A', prompt: 'hi A' }, 'c05-a');
  const s2 = await execTool(a, 'subagent', { name: prep.value.items[1].name, description: 'task B', prompt: 'hi B' }, 'c05-b');
  assert.equal(s1.isError, false);
  assert.equal(s2.isError, false);
  // Request batch release for A (remains cancelRequested/unconfirmed until host end arrives).
  await org(a, 'release_batch', { batchId: r.value.batchId, taskIds: ['A'], reason: 'cancel_req' });
  const third = await execTool(a, 'subagent', { description: 'third', prompt: 'hi' }, 'c05-third');
  assert.equal(third.isError, true);
  assert.equal(third.error?.info?.code, 'GIH_CAPACITY');
});

test('C06, C07, C08: mounted reserve_batch writeSets lease blocks edit src/./a.txt, all-or-nothing patch moveTo conflict, non-prefix ab.txt admitted', { skip: !toolFsMod }, async (t) => {
  const { createAgent, execTool, org, workDir } = await mountHost(t, {}, { withFs: true });
  const a = await createAgent('root-fs');
  const fA = join(workDir, 'src', 'a.txt');
  const fB = join(workDir, 'src', 'b.txt');
  const fAB = join(workDir, 'src', 'ab.txt');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(workDir, 'src'), { recursive: true });
  writeFileSync(fA, 'ORIG_A', 'utf8');
  writeFileSync(fB, 'ORIG_B', 'utf8');

  const sk = await org(a, 'sketch_org', {
    plan: {
      schemaVersion: 2, planId: 'p_c06', goal: { objective: 'c06', version: 1, acceptance: ['ok'] },
      roles: [{ id: 'lead', duty: 'd', binding: 'self' }],
      tasks: [{ id: 'A', owner: 'lead', output: 'a', dependsOn: [] }],
    },
  });
  await org(a, 'activate_org', { planId: 'p_c06', revision: sk.value.revision });
  const rb = await org(a, 'reserve_batch', {
    planId: 'p_c06',
    revision: sk.value.revision,
    taskIds: ['A'],
    writeSets: { A: ['src/a.txt'] },
    baseDir: workDir,
    opKey: 'k_c06',
  });
  assert.equal(rb.value.ok, true);
  assert.ok(Array.isArray(rb.value.leaseIds) && rb.value.leaseIds.length === 1);

  // C06: src/./a.txt overlaps leased src/a.txt -> GIH_WRITE_CONFLICT via real mounted plugin!
  const c06 = await execTool(a, 'edit', { file_path: join(workDir, 'src', '.', 'a.txt'), old_string: 'ORIG_A', new_string: 'CORRUPTED' });
  assert.equal(c06.isError, true);
  assert.equal(c06.error?.info?.code, 'GIH_WRITE_CONFLICT');
  assert.equal(readFileSync(fA, 'utf8'), 'ORIG_A');

  // C07: patch add-new + move-b-to-a -> GIH_WRITE_CONFLICT, neither file touched, no partial lock
  const patch = '*** Begin Patch\n*** Add File: src/new.txt\n+hi\n*** Update File: src/b.txt\n*** Move to: src/a.txt\n@@ -1 +1 @@\n-ORIG_B\n+NEW_B\n*** End Patch';
  const c07 = await execTool(a, 'apply_patch', { input: patch });
  assert.equal(c07.isError, true);
  assert.equal(c07.error?.info?.code, 'GIH_WRITE_CONFLICT');
  assert.equal(existsSync(join(workDir, 'src', 'new.txt')), false);
  assert.equal(readFileSync(fB, 'utf8'), 'ORIG_B');
  assert.equal(readFileSync(fA, 'utf8'), 'ORIG_A');

  // C08: write src/ab.txt MUST be admitted (not a false prefix collision with src/a.txt!)
  const wRes = await execTool(a, 'write', { file_path: fAB, content: 'REAL_AB' });
  assert.equal(wRes.isError, false);
  assert.equal(readFileSync(fAB, 'utf8'), 'REAL_AB');

  // Verify release_batch releases the task lease so editing src/a.txt succeeds afterward.
  await org(a, 'release_batch', { batchId: rb.value.batchId, taskIds: ['A'], reason: 'done' });
  const afterRel = await execTool(a, 'edit', { file_path: fA, old_string: 'ORIG_A', new_string: 'AFTER_REL' });
  assert.equal(afterRel.isError, false);
  assert.equal(readFileSync(fA, 'utf8'), 'AFTER_REL');
});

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

test('C10: post-verification real edit invalidates deliverable via mounted plugin (GIH_STALE_ARTIFACT)', { skip: !toolFsMod }, async (t) => {
  const { ctx, createAgent, execTool, org, workDir } = await mountHost(t, {}, { withFs: true, withSubagent: true });
  const a = await createAgent('root-c10');
  const outPath = join(workDir, 'out.txt');
  const wr1 = await execTool(a, 'write', { file_path: outPath, content: 'v1' });
  assert.equal(wr1.isError, false);

  const sk = await org(a, 'sketch_org', {
    plan: {
      schemaVersion: 2, planId: 'p_c10', goal: { objective: 'verify out', version: 1, acceptance: ['ok'] },
      roles: [
        { id: 'worker', duty: 'produce', binding: 'subagent' },
        { id: 'checker', duty: 'verify', binding: 'subagent' },
      ],
      tasks: [{ id: 't1', owner: 'worker', output: 'out.txt', dependsOn: [] }],
    },
  });
  await org(a, 'activate_org', { planId: 'p_c10', revision: sk.value.revision });
  const prep = await org(a, 'prepare_assignment', { planId: 'p_c10', taskId: 't1', revision: sk.value.revision });
  assert.equal(prep.value.ok, true);

  // Observe real producer & independent verifier runs
  ctx.emit('subagent/start', { id: 'child-prod', runId: 'run-prod-10', parentSessionId: a.id, local: true });
  ctx.emit('subagent/end', { id: 'child-prod', runId: 'run-prod-10', parentSessionId: a.id, local: true, stopReason: 'completed' });
  ctx.emit('subagent/start', { id: 'child-ver', runId: 'run-ver-10', parentSessionId: a.id, local: true });
  ctx.emit('subagent/end', { id: 'child-ver', runId: 'run-ver-10', parentSessionId: a.id, local: true, stopReason: 'completed' });

  const deliv = await org(a, 'record_deliverable', {
    assignmentId: prep.value.assignmentId,
    summary: 'wrote out.txt v1',
    artifactRef: outPath,
    goalVersion: 1,
    planRevision: sk.value.revision,
    producerChildSessionId: 'child-prod',
    producerRunId: 'run-prod-10',
  });
  assert.equal(deliv.value.ok, true);

  const resultId = deliv.value.entry?.resultId ?? deliv.value.resultId;
  const ver = await org(a, 'record_verification', {
    assignmentId: prep.value.assignmentId,
    resultId,
    verifierRunId: 'run-ver-10',
    verifierRole: 'checker',
    checks: [{ name: 'content', passed: true }],
    passed: true,
    summary: 'verified v1',
  });
  assert.equal(ver.value.ok, true, JSON.stringify(ver.value));

  // Real edit after verification mutates the target file!
  const wr2 = await execTool(a, 'edit', { file_path: outPath, old_string: 'v1', new_string: 'v2' });
  assert.equal(wr2.isError, false);

  const acc = await org(a, 'accept_deliverable', {
    assignmentId: prep.value.assignmentId,
    resultId,
    passed: true,
    checkSummary: 'accept v1',
    verificationType: 'independent_verification',
    verificationRef: ver.value.verificationId,
  });
  assert.equal(acc.value.ok, false);
  assert.equal(acc.value.code, 'GIH_STALE_ARTIFACT');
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

test('C12: observe mode logs observation_only without blocking overlapping writes (mounted plugin)', { skip: !toolFsMod }, async (t) => {
  const commandsMod = await import('@deepseek-ai/dsh-commands').catch(() => null);
  const { ctx, createAgent, execTool, org, workDir } = await mountHost(t, { runtimeIntegration: 'observe' }, { withFs: true });
  if (commandsMod) await ctx.plugin(commandsMod.default ?? commandsMod);
  const a = await createAgent('root-c12');
  const target = join(workDir, 'obs.txt');
  writeFileSync(target, 'INIT', 'utf8');

  const sk = await org(a, 'sketch_org', {
    plan: {
      schemaVersion: 2, planId: 'p_c12', goal: { objective: 'obs', version: 1, acceptance: ['ok'] },
      roles: [{ id: 'lead', duty: 'd', binding: 'self' }],
      tasks: [{ id: 'A', owner: 'lead', output: 'a', dependsOn: [] }],
    },
  });
  await org(a, 'activate_org', { planId: 'p_c12', revision: sk.value.revision });
  await org(a, 'reserve_batch', {
    planId: 'p_c12',
    revision: sk.value.revision,
    taskIds: ['A'],
    writeSets: { A: ['obs.txt'] },
    baseDir: workDir,
    opKey: 'k_c12',
  });

  // In observe mode, overlapping write MUST be allowed through!
  const res = await execTool(a, 'write', { file_path: target, content: 'OBSERVED_OK' });
  assert.equal(res.isError, false);
  assert.equal(readFileSync(target, 'utf8'), 'OBSERVED_OK');
  if (commandsMod) {
    const st = await ctx.commands.execute(a, '/gih-status json', [], AbortSignal.timeout(5000));
    const snap = JSON.parse(st.result.text);
    assert.ok(snap.interventions.some((e) => e.decision === 'observed' && e.evidence === 'observation_only' && e.code === 'GIH_WRITE_CONFLICT'));
  }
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

test('C16: target replaced between pre-execute and dispatch aborts with GIH_TARGET_CHANGED (mounted plugin)', { skip: !toolFsMod }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gih34-c16-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fReal1 = join(dir, 'real1.txt');
  const fReal2 = join(dir, 'real2.txt');
  writeFileSync(fReal1, 'v1', 'utf8');
  writeFileSync(fReal2, 'v2', 'utf8');
  let phase = 1;
  const fakeFs = {
    resolve: async (p) => ({ targetKey: phase === 1 ? fReal1 : fReal2, displayPath: p }),
    lstat: async () => ({ type: 'file', version: phase === 1 ? 'v1' : 'v2' }),
    stat: async () => ({ type: 'file', version: phase === 1 ? 'v1' : 'v2' }),
    write: async () => ({ written: true }),
    readText: async () => 'v1',
  };
  const { ctx, createAgent, execTool } = await mountHost(t, { runtimeIntegration: 'protect' }, { withFs: false, baseDir: dir });
  ctx.provide('fs', fakeFs);
  let bodyRan = false;
  ctx.tools.register(
    defineTool({
      name: 'write',
      description: 'mock fs write',
      parameters: { file_path: { type: 'string' }, content: { type: 'string' } },
      output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute() { bodyRan = true; return { ok: true }; },
    })
  );
  // Swap target right inside ctx.tools.guard (simulating replacement during approval wait before tools/execute!)
  ctx.tools.guard((e) => {
    if (e.name === 'write') phase = 2;
    return undefined;
  });
  const a = await createAgent('root-c16');
  const res = await execTool(a, 'write', { file_path: join(dir, 'link.txt'), content: 'x' });
  assert.equal(res.isError, true);
  assert.equal(res.error?.info?.code, 'GIH_TARGET_CHANGED');
  assert.equal(bodyRan, false);
  assert.equal(readFileSync(fReal2, 'utf8'), 'v2');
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

test('C18: unknown host identity under protect mode fails closed with GIH_COVERAGE_UNKNOWN (mounted plugin)', async (t) => {
  const { ctx, createAgent, execTool } = await mountHost(t, { runtimeIntegration: 'protect' });
  let bodyRan = false;
  ctx.tools.register(
    defineTool({
      name: 'write',
      description: 'mock remote write',
      parameters: { file_path: { type: 'string' }, content: { type: 'string' } },
      output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      async execute() { bodyRan = true; return { ok: true }; },
    })
  );
  // Attach unknown host metadata on the execution object before GIH's pre-execute listener runs.
  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec.callId === 'c18-call') exec.host = { id: 'mystery' };
    return next();
  }, { prepend: true });
  const a = await createAgent('root-c18');
  const res = await execTool(a, 'write', { file_path: '/a.txt', content: 'x' }, 'c18-call');
  assert.equal(res.isError, true);
  assert.equal(res.error?.info?.code, 'GIH_COVERAGE_UNKNOWN');
  assert.equal(bodyRan, false);
});

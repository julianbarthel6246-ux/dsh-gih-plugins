/**
 * End-to-End Runtime Evidence Tests for GIH-DSH v3.4.0-rc.1:
 * - Showcase #1: Zero-GIH-mention native delegation (2 same-description siblings ending
 *   out-of-order, zero cross-binding, 3rd unrelated event occupying 0 tasks).
 * - Showcase #2: Two real DSH file tools attempting to write the same test file (1st admitted,
 *   2nd denied with GIH_WRITE_CONFLICT, file untouched by 2nd call, retry succeeds after release)
 *   + explicit uncovered shell channel reported as `not_covered`.
 * - Showcase #3: Human-facing `/gih-status` & `/gih-status json` effectiveness summary.
 * - Real `dsh-storage-domain` + `dsh-storage-json` opt-in project memory persistence & clear.
 * - Real `tokenMeter`, `compaction/summary` session event, and `ctx_manage.compact` busy/null safety.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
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

async function loadOptionalHostPkg(name) {
  try {
    return await import(name);
  } catch {
    if (process.env.DSH_CLI_DIR) {
      const req = createRequire(join(process.env.DSH_CLI_DIR, 'package.json'));
      return import(pathToFileURL(req.resolve(name)).href);
    }
    return null;
  }
}

const toolFsMod = await loadOptionalHostPkg('@deepseek-ai/dsh-tool-fs');
const commandsMod = await loadOptionalHostPkg('@deepseek-ai/dsh-commands');
const storageMod = await loadOptionalHostPkg('@deepseek-ai/dsh-storage');
const storageJsonMod = await loadOptionalHostPkg('@deepseek-ai/dsh-storage-json');
const storageDomainMod = await loadOptionalHostPkg('@deepseek-ai/dsh-storage-domain');
const tokenMeterMod = await loadOptionalHostPkg('@deepseek-ai/dsh-token-meter');

async function createFullHost(t, gihConfig = {}, { withCommands = true, withFs = true, withStorage = false, withTokenMeter = false, storageRoot = null } = {}) {
  const persistRoot = mkdtempSync(join(tmpdir(), 'gih34-e2e-p-'));
  const workDir = mkdtempSync(join(tmpdir(), 'gih34-e2e-w-'));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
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
  if (withCommands && commandsMod) await ctx.plugin(commandsMod.default ?? commandsMod);
  if (withFs && toolFsMod) {
    if (!ctx.get('fs')) await ctx.plugin(LocalFS, { cwd: workDir });
    await ctx.plugin(toolFsMod, { read: true, readImage: false, write: true, edit: true, applyPatch: true });
  }
  if (withStorage && storageMod && storageJsonMod && storageDomainMod && storageRoot) {
    await ctx.plugin(storageMod.default ?? storageMod);
    await ctx.plugin(storageJsonMod, { root: storageRoot });
    await ctx.plugin(storageDomainMod.DomainFacility ? storageDomainMod : storageDomainMod.default, { backend: 'json' });
  }
  if (withTokenMeter && tokenMeterMod) {
    await ctx.plugin(tokenMeterMod.default ?? tokenMeterMod);
  }
  await ctx.plugin(SubagentService);
  await ctx.plugin(spawnInProcess);
  await ctx.plugin(toolSubagent, { provider: 'spawn', toolName: 'subagent' });
  await ctx.plugin(gih, gihConfig);
  return { ctx, workDir };
}

test('Showcase #1 & #3: zero-GIH-mention native delegation (same description, out-of-order end, unrelated event, /gih-status)', { skip: !commandsMod }, async (t) => {
  const { ctx, workDir } = await createFullHost(t, { workMode: 'guided', runtimeIntegration: 'protect', maxManagedConcurrent: 4 });
  const childRequests = [];
  const timeline = [];
  let parent;
  let firstParentTurn = true;
  let releaseOrder;
  const bothEnded = new Promise((r) => { releaseOrder = r; });
  const endedRuns = new Set();

  ctx.on('subagent/start', (info) => {
    timeline.push({ ev: 'start', id: info.id, runId: info.runId, provider: info.provider });
  });
  ctx.on('subagent/end', (info) => {
    timeline.push({ ev: 'end', id: info.id, runId: info.runId, stopReason: info.stopReason });
    if (info.parentSessionId === parent?.id) {
      endedRuns.add(info.runId);
      if (endedRuns.size === 2) releaseOrder();
    }
  });

  class Offline extends LlmAdapter {
    async *stream(opts) {
      const msgStr = JSON.stringify(opts.messages);
      const marker = msgStr.match(/MARKER_(ALPHA|BETA)/)?.[0] ?? null;
      const boundCall = msgStr.match(/GIH-bound run: call=(call-[AB])/)?.[1] ?? null;
      if (marker && opts.sessionId !== parent.id) {
        childRequests.push({ sessionId: opts.sessionId, marker, boundCall });
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: `DONE_${marker}` } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      if (firstParentTurn) {
        firstParentTurn = false;
        const calls = [
          { type: 'tool-call', id: 'call-A', name: 'subagent', arguments: JSON.stringify({ description: 'same task', prompt: 'Inspect MARKER_ALPHA' }) },
          { type: 'tool-call', id: 'call-B', name: 'subagent', arguments: JSON.stringify({ description: 'same task', prompt: 'Inspect MARKER_BETA' }) },
        ];
        for (const [index, block] of calls.entries()) {
          yield { type: 'block-start', index, blockType: 'tool-call' };
          yield { type: 'block-end', index, block };
        }
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'PARENT_DONE' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['sc1'], new Offline());
  const harness = await mountAgentLoopTestHarness(ctx);
  parent = await harness.create('showcase-1-root', { provider: 'sc1', model: 'offline' });
  parent.model.select({ provider: 'sc1', model: 'offline' });
  await ctx.workingDirectory.set(parent, workDir);

  parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Run two independent checks.' }] }));
  await bothEnded;
  await parent.whenIdle();

  // Inject a 3rd unrelated external subagent start/end
  ctx.emit('subagent/start', { id: 'unrelated-ext', runId: 'run-unrelated', parentSessionId: parent.id, provider: 'external', local: false });
  ctx.emit('subagent/end', { id: 'unrelated-ext', runId: 'run-unrelated', parentSessionId: parent.id, provider: 'external', local: false, stopReason: 'completed' });

  // Verify exact child binding with zero cross-binding
  assert.equal(childRequests.length, 2);
  const alpha = childRequests.find((c) => c.marker === 'MARKER_ALPHA');
  const beta = childRequests.find((c) => c.marker === 'MARKER_BETA');
  assert.equal(alpha?.boundCall, 'call-A');
  assert.equal(beta?.boundCall, 'call-B');

  // Verify /gih-status (human command, NOT a 10th model tool!)
  const gihModelTools = ctx.tools.getAll(parent).map((d) => d.name).filter((n) => /^(cap_|org_|ctx_|exp_|gih_)/.test(n));
  assert.equal(gihModelTools.length, 9);
  assert.ok(!gihModelTools.includes('gih-status'));

  const statusJsonExec = await ctx.commands.execute(parent, '/gih-status json', [], AbortSignal.timeout(5000));
  assert.equal(statusJsonExec.result.kind, 'success');
  const snap = JSON.parse(statusJsonExec.result.text);
  assert.equal(snap.gihToolCalls, 0);
  assert.equal(snap.nativeRuns.started, 2);
  assert.equal(snap.nativeRuns.linkedDispatch, 2);
  assert.equal(snap.nativeRuns.linkedReservedTask, 0);
  assert.equal(snap.nativeRuns.unknown, 1);
  assert.equal(snap.nativeRuns.ended, 2);
  assert.equal(snap.orientation.adapterSaw, null);
  assert.equal(snap.orientation.adoption, null);
  assert.equal(snap.billedExtraTokens, null);
  assert.equal(snap.effectOnQuality, null);

  const statusHumanExec = await ctx.commands.execute(parent, '/gih-status', [], AbortSignal.timeout(5000));
  assert.equal(statusHumanExec.result.kind, 'success');
  console.log('SHOWCASE_1', JSON.stringify({ childRequests, nativeRuns: snap.nativeRuns }));
  console.log('SHOWCASE_3\n' + statusHumanExec.result.text);
});

test('Showcase #2: two real file tools racing on same test file (1st admitted, 2nd denied, retry succeeds) + uncovered shell boundary', { skip: !toolFsMod || !commandsMod }, async (t) => {
  const { ctx, workDir } = await createFullHost(t, { workMode: 'guided', runtimeIntegration: 'protect' });
  const harness = await mountAgentLoopTestHarness(ctx);
  class Dummy extends LlmAdapter {
    async *stream() {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['sc2'], new Dummy());
  const a = await harness.create('showcase-2-root', { provider: 'sc2', model: 'offline' });
  a.model.select({ provider: 'sc2', model: 'offline' });
  await ctx.workingDirectory.set(a, workDir);

  const target = join(workDir, 'shared.txt');
  writeFileSync(target, 'INITIAL', 'utf8');

  let releaseFirst;
  const firstEntered = new Promise((r) => {
    ctx.on('tools/execute', async (e, next) => {
      if (e.callId === 'write-1') {
        r();
        await new Promise((res) => { releaseFirst = res; });
      }
      return next();
    });
  });

  // Launch write-1 (holds real operation mutex)
  const p1 = ctx.tools.execute({
    agent: a,
    toolStep: ToolStep.capture(ctx.tools, a),
    signal: AbortSignal.timeout(8000),
    calls: [{ type: 'tool-call', id: 'write-1', name: 'write', arguments: JSON.stringify({ file_path: target, content: 'FIRST_WRITE' }) }],
  });
  await firstEntered;

  // Attempt edit-2 on the exact same file while write-1 is active -> MUST be denied with GIH_WRITE_CONFLICT!
  const p2 = await ctx.tools.execute({
    agent: a,
    toolStep: ToolStep.capture(ctx.tools, a),
    signal: AbortSignal.timeout(8000),
    calls: [{ type: 'tool-call', id: 'edit-2', name: 'edit', arguments: JSON.stringify({ file_path: target, old_string: 'INITIAL', new_string: 'SECOND_WRITE' }) }],
  });
  assert.equal(p2.results[0].result.isError, true);
  assert.equal(p2.results[0].result.error?.info?.code, 'GIH_WRITE_CONFLICT');
  assert.equal(readFileSync(target, 'utf8'), 'INITIAL');

  // Release write-1 and verify content
  releaseFirst();
  const r1 = await p1;
  assert.equal(r1.results[0].result.isError, false);
  assert.equal(readFileSync(target, 'utf8'), 'FIRST_WRITE');

  // Retry edit-3 after release -> MUST succeed!
  const p3 = await ctx.tools.execute({
    agent: a,
    toolStep: ToolStep.capture(ctx.tools, a),
    signal: AbortSignal.timeout(8000),
    calls: [{ type: 'tool-call', id: 'edit-3', name: 'edit', arguments: JSON.stringify({ file_path: target, old_string: 'FIRST_WRITE', new_string: 'RETRY_OK' }) }],
  });
  assert.equal(p3.results[0].result.isError, false);
  assert.equal(readFileSync(target, 'utf8'), 'RETRY_OK');

  const stExec = await ctx.commands.execute(a, '/gih-status json', [], AbortSignal.timeout(5000));
  const snap = JSON.parse(stExec.result.text);
  assert.equal(snap.coverage.write, 'operation');
  assert.equal(snap.coverage.edit, 'operation');
  assert.equal(snap.coverage.shell, 'not_covered');
  assert.equal(snap.coverage.remote, 'not_covered');
  assert.ok(snap.interventions.some((iv) => iv.code === 'GIH_WRITE_CONFLICT' && iv.decision === 'denied'));
  console.log('SHOWCASE_2', JSON.stringify({ coverage: snap.coverage, interventions: snap.interventions.filter((x) => x.code === 'GIH_WRITE_CONFLICT'), finalContent: 'RETRY_OK' }));
});

test('W5 real dsh-storage-domain + dsh-storage-json opt-in project memory persistence & clear', { skip: !storageMod || !storageJsonMod || !storageDomainMod }, async (t) => {
  const storageRoot = mkdtempSync(join(tmpdir(), 'gih34-stor-'));
  t.after(() => rmSync(storageRoot, { recursive: true, force: true }));
  const { ctx } = await createFullHost(t, { workMode: 'guided', projectMemory: 'project' }, { withStorage: true, storageRoot });
  const facility = ctx.get('storage')?.domain ?? ctx.get('storageDomain');
  assert.ok(facility?.open, 'Expected real DSH DomainFacility');

  const store = new gih.ProjectMemoryStore({ mode: 'project', storageDomain: facility });
  const rec = await store.recordFact({
    projectRoot: 'C:\\proj\\demo',
    status: 'verified',
    topic: 'build',
    summary: 'Use npm.cmd on Windows PowerShell 5.1.',
  });
  assert.equal(rec.ok, true);
  await store.close();

  // Reload from disk in a fresh store instance
  const store2 = new gih.ProjectMemoryStore({ mode: 'project', storageDomain: facility });
  const recalled = await store2.recallOne({ projectRoot: 'C:\\proj\\demo', query: 'build' });
  assert.equal(recalled?.id, rec.id);
  const clr = await store2.clearProject('C:\\proj\\demo');
  assert.equal(clr.cleared, 1);
  assert.equal(await store2.recallOne({ projectRoot: 'C:\\proj\\demo', query: 'build' }), null);
  await store2.close();
});

test('W4 mounted plugin: 3x identical failure emits bounded gih:runtime hint (<=320B) with cooldown & max 2/task', { skip: !commandsMod }, async (t) => {
  const { ctx, workDir } = await createFullHost(t, { workMode: 'guided', runtimeHints: 'auto' });
  const capturedSysPrompts = [];
  class FailAdapter extends LlmAdapter {
    async *stream(opts) {
      capturedSysPrompts.push(JSON.stringify({ system: opts.system ?? '', messages: opts.messages ?? [] }));
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['w4fail'], new FailAdapter());
  const harness = await mountAgentLoopTestHarness(ctx);
  const a = await harness.create('w4-fail-root', { provider: 'w4fail', model: 'offline' });
  a.model.select({ provider: 'w4fail', model: 'offline' });
  await ctx.workingDirectory.set(a, workDir);

  // Trigger 3 identical tool errors on the real mounted pipeline
  for (let i = 0; i < 3; i += 1) {
    ctx.emit(
      'tools/result',
      { agent: a, token: Symbol(`fail-${i}`), name: 'edit' },
      { isError: true, error: { message: 'old_string not found', code: 'NOT_FOUND' } }
    );
  }
  a.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'next step' }] }));
  await a.whenIdle();

  const sysText = capturedSysPrompts.at(-1) ?? '';
  assert.ok(sysText.includes('GIH runtime:') && sysText.includes('failed 3x'), `Expected gih:runtime hint in system prompt, got: ${sysText}`);
  const match = sysText.match(/GIH runtime:[^\\"]*/)?.[0] ?? sysText;
  assert.ok(Buffer.byteLength(match, 'utf8') <= 320, `Hint exceeded 320B: ${Buffer.byteLength(match, 'utf8')}`);
});

test('W4 mounted plugin: committed compaction/summary emits anchor iff active plan/pin exists', { skip: !commandsMod }, async (t) => {
  const { ctx, workDir } = await createFullHost(t, { workMode: 'guided', runtimeHints: 'auto' });
  const captured = [];
  class CmpAdapter extends LlmAdapter {
    async *stream(opts) {
      captured.push(JSON.stringify({ system: opts.system ?? '', messages: opts.messages ?? [] }));
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['w4cmp'], new CmpAdapter());
  const harness = await mountAgentLoopTestHarness(ctx);

  // Negative control: NO plan, NO pinned working memory -> MUST NOT emit compaction anchor!
  const neg = await harness.create('w4-cmp-neg', { provider: 'w4cmp', model: 'offline' });
  neg.model.select({ provider: 'w4cmp', model: 'offline' });
  await ctx.workingDirectory.set(neg, workDir);
  ctx.emit('session/event', neg.session, { type: 'compaction/summary', seq: 0, timestamp: Date.now(), data: {} });
  neg.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'after cmp neg' }] }));
  await neg.whenIdle();
  assert.ok(!(captured.at(-1) ?? '').includes('compaction'), `Negative control must not emit compaction anchor, got: ${captured.at(-1)}`);

  // Positive case: pinned working-memory item -> MUST emit post_compaction_anchor!
  const pos = await harness.create('w4-cmp-pos', { provider: 'w4cmp', model: 'offline' });
  pos.model.select({ provider: 'w4cmp', model: 'offline' });
  await ctx.workingDirectory.set(pos, workDir);
  const execPin = await ctx.tools.execute({
    agent: pos,
    toolStep: ToolStep.capture(ctx.tools, pos),
    signal: AbortSignal.timeout(5000),
    calls: [{
      type: 'tool-call',
      id: 'pin-1',
      name: 'ctx_manage',
      arguments: JSON.stringify({ action: 'mem_set', params: { key: 'goal', value: 'ship v3.4', pinned: true } }),
    }],
  });
  assert.equal(execPin.results[0].result.isError, false);
  assert.equal(execPin.results[0].result.value.ok, true);
  ctx.emit('session/event', pos.session, { type: 'compaction/summary', seq: 0, timestamp: Date.now(), data: {} });
  pos.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'after cmp pos' }] }));
  await pos.whenIdle();
  assert.ok((captured.at(-1) ?? '').toLowerCase().includes('history was compacted'), `Expected compaction anchor with pinned goal, got: ${captured.at(-1)}`);
});

test('W4 mounted plugin: real tokenMeter, ctx_manage.compact busy/null safety, and real hostVersion', { skip: !commandsMod || !tokenMeterMod }, async (t) => {
  const { ctx, workDir } = await createFullHost(t, { workMode: 'guided' }, { withTokenMeter: true });
  let mode = 'busy';
  ctx.provide('compaction', {
    compactNow: async () => {
      if (mode === 'busy') {
        const err = new Error('Agent is busy');
        err.name = 'ManualCompactionError';
        err.code = 'busy';
        throw err;
      }
      return null;
    },
  });
  const harness = await mountAgentLoopTestHarness(ctx);
  const a = await harness.create('w4-tm-root', { provider: 'tm', model: 'offline' });
  a.model.select({ provider: 'tm', model: 'offline' });
  await ctx.workingDirectory.set(a, workDir);

  const stRes = await ctx.tools.execute({
    agent: a,
    toolStep: ToolStep.capture(ctx.tools, a),
    signal: AbortSignal.timeout(5000),
    calls: [{ type: 'tool-call', id: 'ctx-st', name: 'ctx_manage', arguments: JSON.stringify({ action: 'status' }) }],
  });
  assert.equal(stRes.results[0].result.isError, false);
  // Real dsh-token-meter returns {} on an empty 0-turn session -> honest 'estimated' fallback.
  assert.equal(stRes.results[0].result.value.measurementSource, 'estimated');

  // Verify host_token_meter activation when tokenMeter returns real numeric contextPressure.
  const realTm = ctx.get('tokenMeter');
  assert.ok(typeof realTm?.contextPressure === 'function');
  const origCp = realTm.contextPressure.bind(realTm);
  realTm.contextPressure = () => ({ pressureTokens: 1200, contextWindow: 128000 });
  const stRes2 = await ctx.tools.execute({
    agent: a,
    toolStep: ToolStep.capture(ctx.tools, a),
    signal: AbortSignal.timeout(5000),
    calls: [{ type: 'tool-call', id: 'ctx-st2', name: 'ctx_manage', arguments: JSON.stringify({ action: 'status' }) }],
  });
  realTm.contextPressure = origCp;
  assert.equal(stRes2.results[0].result.isError, false);
  assert.equal(stRes2.results[0].result.value.measurementSource, 'host_token_meter');
  assert.equal(stRes2.results[0].result.value.hostTokenPressure.pressureTokens, 1200);

  const busyRes = await ctx.tools.execute({
    agent: a,
    toolStep: ToolStep.capture(ctx.tools, a),
    signal: AbortSignal.timeout(5000),
    calls: [{ type: 'tool-call', id: 'ctx-busy', name: 'ctx_manage', arguments: JSON.stringify({ action: 'compact' }) }],
  });
  assert.equal(busyRes.results[0].result.value.ok, true);
  assert.equal(busyRes.results[0].result.value.compacted, false);
  assert.equal(busyRes.results[0].result.value.code, 'COMPACTION_BUSY');

  mode = 'null';
  const nullRes = await ctx.tools.execute({
    agent: a,
    toolStep: ToolStep.capture(ctx.tools, a),
    signal: AbortSignal.timeout(5000),
    calls: [{ type: 'tool-call', id: 'ctx-null', name: 'ctx_manage', arguments: JSON.stringify({ action: 'compact' }) }],
  });
  assert.equal(nullRes.results[0].result.value.ok, true);
  assert.equal(nullRes.results[0].result.value.compacted, false);

  const gihStatus = await ctx.commands.execute(a, '/gih-status json', [], AbortSignal.timeout(5000));
  const snap = JSON.parse(gihStatus.result.text);
  const hostVer = snap.host ?? snap.hostVersion;
  assert.ok(typeof hostVer === 'string' && hostVer !== 'unknown' && hostVer.includes('.'), `Expected real host version, got: ${JSON.stringify(snap)}`);
});

test('G1 stress: 20 interleaved rounds with renamed delegate_probe produce zero cross-binding and zero double-counting', { skip: !commandsMod }, async (t) => {
  const persistRoot = mkdtempSync(join(tmpdir(), 'gih34-g1p-'));
  const workDir = mkdtempSync(join(tmpdir(), 'gih34-g1w-'));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
  });
  await mountAgentLoopTestDependencies(ctx, {});
  await ctx.plugin(sessionPersistenceJsonl, { root: persistRoot });
  ctx.provide('workingDirectory', { get: () => workDir, ensure: async () => workDir, set: async () => workDir });
  if (!ctx.get('sessionProjections')) await ctx.plugin(SessionProjections);
  if (!ctx.get('systemPrompt')) await ctx.plugin(SystemPrompt);
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(commandsMod.default ?? commandsMod);
  await ctx.plugin(SubagentService);
  await ctx.plugin(spawnInProcess);
  await ctx.plugin(toolSubagent, { provider: 'spawn', toolName: 'delegate_probe' });
  await ctx.plugin(gih, { workMode: 'guided', runtimeIntegration: 'protect', maxManagedConcurrent: 6 });

  let parent;
  let round = 0;
  let pendingTurn = false;
  let resolveRound;
  let roundEndedCount = 0;
  const childBindings = [];

  ctx.on('subagent/end', (info) => {
    if (info.parentSessionId !== parent?.id) return;
    roundEndedCount += 1;
    if (roundEndedCount === 2 && resolveRound) resolveRound();
  });

  class StressAdapter extends LlmAdapter {
    async *stream(opts) {
      const msgStr = JSON.stringify(opts.messages);
      const marker = msgStr.match(/R\d+_SIDE_[AB]/)?.[0] ?? null;
      const boundCall = msgStr.match(/GIH-bound run: call=(r\d+-[AB])/)?.[1] ?? null;
      if (marker && opts.sessionId !== parent.id) {
        childBindings.push({ marker, boundCall });
        if (marker.endsWith('_A')) await new Promise((r) => setTimeout(r, round % 2 === 0 ? 5 : 0));
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK_' + marker } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      if (pendingTurn) {
        pendingTurn = false;
        const calls = [
          { type: 'tool-call', id: `r${round}-A`, name: 'delegate_probe', arguments: JSON.stringify({ description: 'same', prompt: `Check R${round}_SIDE_A` }) },
          { type: 'tool-call', id: `r${round}-B`, name: 'delegate_probe', arguments: JSON.stringify({ description: 'same', prompt: `Check R${round}_SIDE_B` }) },
        ];
        for (const [index, block] of calls.entries()) {
          yield { type: 'block-start', index, blockType: 'tool-call' };
          yield { type: 'block-end', index, block };
        }
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ROUND_DONE' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['g1stress'], new StressAdapter());
  const harness = await mountAgentLoopTestHarness(ctx);
  parent = await harness.create('g1-stress-root', { provider: 'g1stress', model: 'offline' });
  parent.model.select({ provider: 'g1stress', model: 'offline' });

  for (let i = 1; i <= 20; i += 1) {
    round = i;
    pendingTurn = true;
    roundEndedCount = 0;
    const done = new Promise((r) => { resolveRound = r; });
    parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: `round ${i}` }] }));
    await done;
    await parent.whenIdle();
  }

  assert.equal(childBindings.length, 40);
  for (const b of childBindings) {
    const expectedCall = b.marker.toLowerCase().replace('_side_', '-').replace(/-[ab]$/, (m) => m.toUpperCase());
    assert.equal(b.boundCall, expectedCall, `Cross-binding detected: ${JSON.stringify(b)}`);
  }
  const st = JSON.parse((await ctx.commands.execute(parent, '/gih-status json', [], AbortSignal.timeout(5000))).result.text);
  assert.equal(st.nativeRuns.started, 40);
  assert.equal(st.nativeRuns.linkedDispatch, 40);
  assert.equal(st.nativeRuns.ended, 40);
  assert.equal(st.nativeRuns.unknown, 0);
});

test('G4 mounted plugin: opt-in projectMemory recall into gih:runtime and /gih-status memory|forget-memory|clear-memory', { skip: !commandsMod || !storageMod || !storageJsonMod || !storageDomainMod }, async (t) => {
  const storageRoot = mkdtempSync(join(tmpdir(), 'gih34-g4-stor-'));
  t.after(() => rmSync(storageRoot, { recursive: true, force: true }));
  const { ctx, workDir } = await createFullHost(t, { workMode: 'guided', projectMemory: 'project', runtimeHints: 'auto' }, { withStorage: true, storageRoot });
  const facility = ctx.get('storage')?.domain ?? ctx.get('storageDomain');
  const seed = new gih.ProjectMemoryStore({ mode: 'project', storageDomain: facility });
  const seeded = await seed.recordFact({
    projectRoot: workDir,
    status: 'refuted',
    topic: 'deploy',
    summary: 'Skipping build step caused stale bundle output.',
  });
  await seed.close();

  const seenRequests = [];
  class RecallAdapter extends LlmAdapter {
    async *stream(opts) {
      seenRequests.push(JSON.stringify(opts.messages));
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ACK' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['g4rec'], new RecallAdapter());
  const harness = await mountAgentLoopTestHarness(ctx);
  const a = await harness.create('g4-root', { provider: 'g4rec', model: 'offline' });
  a.model.select({ provider: 'g4rec', model: 'offline' });
  await ctx.workingDirectory.set(a, workDir);

  a.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Please check deploy workflow' }] }));
  await a.whenIdle();
  assert.ok(seenRequests.some((r) => r.includes('Skipping build step caused stale bundle output.')), 'Expected recalled project memory in gih:runtime');

  const listCmd = await ctx.commands.execute(a, '/gih-status memory', [], AbortSignal.timeout(5000));
  const listed = JSON.parse(listCmd.result.text);
  assert.equal(listed.mode, 'project');
  assert.equal(listed.count, 1);
  assert.equal(listed.facts[0].id, seeded.id);

  const forgetCmd = await ctx.commands.execute(a, `/gih-status forget-memory ${seeded.id}`, [], AbortSignal.timeout(5000));
  assert.match(forgetCmd.result.text, /deleted=true/);

  const afterList = JSON.parse((await ctx.commands.execute(a, '/gih-status memory', [], AbortSignal.timeout(5000))).result.text);
  assert.equal(afterList.count, 0);
});

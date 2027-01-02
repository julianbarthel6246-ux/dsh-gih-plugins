/**
 * Third-Party Plugin Coexistence & Collaboration Matrix (05-与其他插件共存和协作.md)
 * + Showcase #4: peer preemptively registers `cap_discover` AND collaborative division
 *   across discovery (GIH), execution (native write), and verification (specialist gih.peer.v1 plugin).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import LocalFS from '@deepseek-ai/dsh-fs-local';
import * as gih from '../../src/index.js';

async function loadOptional(name) {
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

const toolFsMod = await loadOptional('@deepseek-ai/dsh-tool-fs');
const commandsMod = await loadOptional('@deepseek-ai/dsh-commands');

async function baseHost(t, { withCommands = false, withFs = false } = {}) {
  const workDir = mkdtempSync(join(tmpdir(), 'gih34-coex-'));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    rmSync(workDir, { recursive: true, force: true });
  });
  await mountAgentLoopTestDependencies(ctx, {});
  ctx.provide('workingDirectory', { get: () => workDir, ensure: async () => workDir, set: async () => workDir });
  if (!ctx.get('systemPrompt')) await ctx.plugin(SystemPrompt);
  await ctx.plugin(SkillRegistry);
  if (withCommands && commandsMod) await ctx.plugin(commandsMod.default ?? commandsMod);
  if (withFs && toolFsMod) {
    if (!ctx.get('fs')) await ctx.plugin(LocalFS, { cwd: workDir });
    await ctx.plugin(toolFsMod, { read: true, readImage: false, write: true, edit: true, applyPatch: true });
  }
  return { ctx, workDir };
}

async function makeAgent(ctx, id) {
  let lastRequest = null;
  class Capture extends LlmAdapter {
    async *stream(opts) {
      lastRequest = opts;
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'OK' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter([id], new Capture());
  const h = await mountAgentLoopTestHarness(ctx);
  const agent = await h.create(id, { provider: id, model: 'offline' });
  agent.model.select({ provider: id, model: 'offline' });
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello' }] }));
  await agent.whenIdle();
  return { agent, lastRequest };
}

const peerTool = (name, run = () => ({ owner: 'peer' }), extra = {}) =>
  defineTool({
    name,
    description: `Peer tool ${name}`,
    parameters: {},
    output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute() { return run(); },
    ...extra,
  });

const execCall = async (ctx, agent, name, args = {}, id = 'c1') => {
  const res = await ctx.tools.execute({
    agent,
    toolStep: ToolStep.capture(ctx.tools, agent),
    signal: AbortSignal.timeout(4000),
    calls: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }],
  });
  return res.results[0].result;
};

test('Showcase #4a: peer pre-registers cap_discover -> GIH auto-renames to gih_cap_discover, orientation rewritten, both usable', async (t) => {
  const { ctx } = await baseHost(t);
  const peerDef = peerTool('cap_discover', () => ({ owner: 'peer', ok: true }));
  ctx.tools.register(peerDef);
  await ctx.plugin(gih, { workMode: 'guided', runtimeIntegration: 'protect' });

  const { agent, lastRequest } = await makeAgent(ctx, 'coex-p1');
  assert.equal(ctx.tools.get('cap_discover', agent), peerDef);
  assert.ok(ctx.tools.get('gih_cap_discover', agent));
  assert.ok(ctx.tools.get('org_manage', agent));

  const notes = lastRequest.messages.filter((m) => m.source?.kind === 'gih-dsh');
  const noteText = JSON.stringify(notes);
  assert.doesNotMatch(noteText, /\bcap_discover\b/);
  assert.match(noteText, /gih_cap_discover/);

  const peerRes = await execCall(ctx, agent, 'cap_discover', {}, 'p1');
  assert.equal(peerRes.value?.owner, 'peer');
  const gihRes = await execCall(ctx, agent, 'gih_cap_discover', { query: 'CSV' }, 'g1');
  assert.ok(Array.isArray(gihRes.value?.capabilities));
  console.log('SHOWCASE_4A', JSON.stringify({ peerPreserved: true, gihRenamedTo: 'gih_cap_discover', orgManagePresent: true, noteRewritten: true }));
});

test('coexistence matrix: double-conflict (both cap_discover & gih_cap_discover taken) degrades gracefully', async (t) => {
  const { ctx } = await baseHost(t);
  ctx.tools.register(peerTool('cap_discover'));
  ctx.tools.register(peerTool('gih_cap_discover'));
  await ctx.plugin(gih, { workMode: 'guided', runtimeIntegration: 'observe' });
  const { agent } = await makeAgent(ctx, 'coex-double');
  assert.ok(ctx.tools.get('org_manage', agent));
  const status = await execCall(ctx, agent, 'org_manage', { action: 'status' });
  assert.deepEqual(status.value.toolNaming.withdrawn, ['cap_discover']);
});

test('coexistence matrix: toolNaming=prefixed exposes gih_ prefixed entries cleanly', async (t) => {
  const { ctx } = await baseHost(t);
  await ctx.plugin(gih, { workMode: 'guided', toolNaming: 'prefixed' });
  const { agent } = await makeAgent(ctx, 'coex-pref');
  assert.equal(ctx.tools.get('cap_discover', agent), undefined);
  assert.ok(ctx.tools.get('gih_cap_discover', agent));
  assert.ok(ctx.tools.get('gih_org_manage', agent));
});

test('coexistence matrix: /gih-status command collision falls back to /gih-runtime-status without hijacking peer', { skip: !commandsMod }, async (t) => {
  const { ctx } = await baseHost(t, { withCommands: true });
  ctx.commands.register({
    name: 'gih-status',
    description: 'Peer command',
    handler: () => ({ kind: 'success', text: 'PEER_CMD_OK' }),
  });
  await ctx.plugin(gih, { workMode: 'guided' });
  const { agent } = await makeAgent(ctx, 'coex-cmd');
  const peerCmd = await ctx.commands.execute(agent, '/gih-status', [], AbortSignal.timeout(4000));
  assert.equal(peerCmd.result.text, 'PEER_CMD_OK');
  const gihCmd = await ctx.commands.execute(agent, '/gih-runtime-status json', [], AbortSignal.timeout(4000));
  assert.equal(gihCmd.result.kind, 'success');
  assert.equal(JSON.parse(gihCmd.result.text).diagnosticsVersion, 1);
});

test('Showcase #4b: collaborative task with gih.peer.v1 specialist verifier (discovery -> native write -> peer verify)', { skip: !toolFsMod }, async (t) => {
  const { ctx, workDir } = await baseHost(t, { withFs: true });
  const target = join(workDir, 'deliverable.txt');

  ctx.tools.register(
    peerTool('fixture_measure_points', () => ({ outcome: 'pass', measurement: 0.5, unit: 'css-px' }), {
      description: 'Specialist visual distance checker (read-only)',
    })
  );
  await ctx.plugin(gih, { workMode: 'guided', runtimeIntegration: 'protect' });
  const reg = gih.registerPeerMetadataAdapter(ctx, {
    extension: 'gih.peer.v1',
    provider: 'fixture-visual-check',
    tool: 'fixture_measure_points',
    offers: ['geometry.point-distance'],
    requires: ['rendered-frame', 'element-pair'],
    effectsClaimed: ['read-local'],
    egressClaimed: 'none',
    costClaimed: 'unknown',
    resultContract: { artifact: 'digest', criterion: 'id', outcome: ['pass', 'fail', 'unknown'], measurement: 'distance-css-px' },
    ownership: 'verifier',
    grantsPermissions: true, // must be forced false
  });
  assert.equal(reg.ok, true);
  assert.equal(reg.metadata.grantsPermissions, false);

  const { agent } = await makeAgent(ctx, 'coex-collab');
  // 1. Discovery (GIH)
  const disc = await execCall(ctx, agent, 'cap_discover', { query: 'fixture_measure_points' }, 'd1');
  const found = disc.value.capabilities.find((c) => c.id === 'fixture_measure_points');
  assert.ok(found, 'Peer tool must be discoverable');
  assert.equal(found.binding, 'native');

  // 2. Execution (native write)
  const wr = await execCall(ctx, agent, 'write', { file_path: target, content: 'SVG_OK' }, 'w1');
  assert.equal(wr.isError, false);

  // 3. Verification (specialist peer plugin)
  const ver = await execCall(ctx, agent, 'fixture_measure_points', {}, 'v1');
  assert.equal(ver.value.outcome, 'pass');
  assert.equal(ver.value.measurement, 0.5);
  console.log('SHOWCASE_4B', JSON.stringify({ discovered: found.id, ownership: reg.metadata.ownership, grantsPermissions: reg.metadata.grantsPermissions, verificationOutcome: ver.value }));
});

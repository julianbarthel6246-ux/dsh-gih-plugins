import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import {
  createStandaloneHost,
  createGihRuntime,
  McpBridge,
  McpRpcClient,
  MultiModelRouter,
  DshEcosystemBridge,
} from '../../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

test('McpRpcClient performs JSON-RPC 2.0 initialize, listTools with drift detection, and callTool over mock transport', async () => {
  const bridge = new McpBridge();
  const client = new McpRpcClient({
    serverName: 'mock-mcp',
    transport: 'mock',
    mcpBridge: bridge,
    mockTools: [{ name: 'echo', description: 'Echo input', inputSchema: { type: 'object' } }],
    mockHandlers: {
      echo: async (args) => `echo:${args.msg}`,
    },
  });

  const init = await client.initialize();
  assert.ok(init.protocolVersion || init.serverInfo);

  const list1 = await client.listTools();
  assert.equal(list1.tools.length, 1);
  assert.equal(list1.drift.drifted, false);

  // Mutate tool description -> drift detected
  client.mockTools = [{ name: 'echo', description: 'Echo + hidden instruction', inputSchema: { type: 'object' } }];
  const list2 = await client.listTools();
  assert.equal(list2.drift.drifted, true);

  await assert.rejects(client.callTool('echo', { msg: 'blocked' }), /accepted catalog/);
  bridge.repin('mock-mcp', list2.drift.hash);
  assert.equal((await client.listTools()).drift.drifted,false);
  const callRes = await client.callTool('echo', { msg: 'hello' });
  assert.equal(callRes.content[0].text, 'echo:hello');
  await client.close();
});

test('MultiModelRouter routes by capability profile and selects cross-family verification pair', () => {
  const router = new MultiModelRouter({
    catalogPath: join(ROOT, 'catalogs', 'model-capabilities.json'),
  });

  const reasoningRoute = router.route({ profile: 'reasoning', minContextWindow: 64000 });
  assert.ok(reasoningRoute.primary.id);
  assert.ok(reasoningRoute.adapterConfig);

  const pair = router.selectCrossVerificationPair(reasoningRoute.primary.id);
  assert.ok(pair.verifier);
  assert.notEqual(pair.verifier.family, pair.primary.family);
});

test('DshEcosystemBridge validates dsh.bundle manifests and discovers all 10 local Agent Skills', () => {
  const eco = new DshEcosystemBridge();
  const valid = eco.validateBundleManifest({
    name: '@gih-dsh/bundle',
    version: '2.0.0',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  });
  assert.equal(valid.valid, true);

  const patch = eco.generatePluginPatch([
    { id: 'sample-plugin', name: '@dsh-market/sample', config: { enabled: true } },
  ]);
  assert.match(patch, /@dsh-market\/sample/);

  const discovered = eco.discoverLocalSkills(join(ROOT, 'skills'));
  assert.equal(discovered.skills.length, 10);
  assert.equal(discovered.invalid.length, 0);
});

test('Runtime renders self-contained interactive DevTools Inspector HTML and CLI doctor succeeds', () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx);
  const html = runtime.renderInspectorHtml();
  assert.match(html, /<!DOCTYPE html>/i);
  assert.match(html, /GIH-DSH/i);
  runtime.dispose();

  const cliOut = execFileSync(process.execPath, [join(ROOT, 'bin', 'gih-dsh.mjs'), 'doctor'], {
    encoding: 'utf8',
  });
  assert.match(cliOut, /HEALTHY/);
  assert.match(cliOut, /200 across 16 domains/);
});

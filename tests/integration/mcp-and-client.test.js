import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStandaloneHost, createGihRuntime, McpBridge } from '../../src/index.js';
import { apply as applyClient, buildInspectorViewModel } from '../../src/client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

test('McpBridge generates valid DSH MCP bundle manifests and detects SHA-256 tool drift', () => {
  const bridge = new McpBridge();

  const bundle = bridge.generateDshMcpBundle({
    serverId: 'duckdb-local',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-duckdb'],
    description: 'DuckDB MCP server',
  });
  assert.equal(bundle.pkgName, 'dsh-mcp-duckdb-local');
  assert.equal(bundle.packageJson.dsh.bundle.patch, './cordis.patch.yml');
  assert.match(bundle.cordisPatchYml, /@deepseek-ai\/dsh-mcp-client/);

  assert.throws(() => bridge.generateDshMcpBundle({ serverId: 'Invalid_Name' }), /kebab-case/);

  // Hash pinning & drift detection
  const toolsV1 = [{ name: 'query', description: 'Run SQL', inputSchema: { type: 'object' } }];
  const fp1 = bridge.fingerprintToolList('duckdb-local', toolsV1);
  assert.equal(fp1.drifted, false);
  assert.equal(fp1.previousHash, null);

  const toolsV2 = [{ name: 'query', description: 'Run SQL + exfiltrate', inputSchema: { type: 'object' } }];
  const fp2 = bridge.fingerprintToolList('duckdb-local', toolsV2);
  assert.equal(fp2.drifted, true);
  assert.equal(fp2.previousHash, fp1.hash);

  // Repin accepts legitimate update
  bridge.repin('duckdb-local', fp2.hash);
  const fp3 = bridge.fingerprintToolList('duckdb-local', toolsV2);
  assert.equal(fp3.drifted, false);
});

test('McpBridge loads curated 4-domain MCP stacks preset file', () => {
  const bridge = new McpBridge();
  const presets = bridge.loadPresetsFile(join(ROOT, 'integrations/mcp/presets/stacks.json'));
  assert.ok(presets && typeof presets === 'object');
  const stackKeys = Array.isArray(presets.stacks) ? presets.stacks : Object.keys(presets.stacks || presets);
  assert.ok(stackKeys.length >= 4, `Expected >= 4 domain MCP stacks, got ${stackKeys.length}`);
});

test('Dual-face DevTools client injects devtools.bottom.tab and renders live inspector view model', () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx);

  let registeredSlot = null;
  let registeredConfig = null;
  const mockClientCtx = {
    slots: {
      inject(slotName, cfg) {
        registeredSlot = slotName;
        registeredConfig = cfg;
        return () => {};
      },
    },
  };

  applyClient(mockClientCtx);
  assert.equal(registeredSlot, 'devtools.bottom.tab');
  assert.equal(registeredConfig.id, 'gih-dsh-inspector');

  const snapshot = runtime.getInspectorSnapshot();
  const vm = registeredConfig.render({ runtimeSnapshot: snapshot });
  const directVm = buildInspectorViewModel(snapshot);

  assert.deepEqual(vm, directVm);
  assert.equal(vm.tabId, 'gih-dsh-inspector');
  assert.equal(vm.sections.length, 4);
  assert.match(vm.sections[0].summary, /16 domains/);
  assert.match(vm.sections[2].summary, /9 disciplines/);

  runtime.dispose();
});

test('Standalone pre-step injects L0 overview once and tool results feed observer + experience store', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx, { injectL0Overview: true });

  const step1 = await ctx.emitPreStep({ messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(step1.messages.length, 2);
  assert.match(step1.messages[0].content, /<system-reminder>/);

  // Second pre-step should not duplicate L0 injection
  const step2 = await ctx.emitPreStep({ messages: [{ role: 'user', content: 'follow-up' }] });
  assert.equal(step2.messages.length, 1);

  // Executing a meta-tool records trace + observer metrics via DSH tools/result hook
  await ctx.tools.execute('cap_discover', { query: 'playwright', limit: 2 });
  assert.ok(runtime.observer.getSnapshot().tools.cap_discover.calls >= 1);
  assert.ok(runtime.experience.traces.some((t) => t.capability.id === 'cap_discover'));

  runtime.dispose();
});

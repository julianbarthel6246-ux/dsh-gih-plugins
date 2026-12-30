import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createStandaloneHost,
  createGihRuntime,
  ContextMemoryBridge,
  TopologyEngine,
  DependencyResolver,
  CapabilityRegistry,
  StorageAdapter,
  McpRpcClient,
  DshEcosystemBridge,
  renderInspectorHtml,
} from '../../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

test('v2.2.0: Trusted Python fixture handles print(), multiline triple-quoted strings, and timeout asynchronously', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx, { allowTrustedLocalScripts: true, ephemeralTimeoutMs: 600 });

  try {
    // 1. User print() and triple-quoted multiline string do not break JSON output or indentation
    const created = await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_python',
      name: 'py_multiline_printer',
      purpose: 'Test print() isolation and multiline triple-quoted strings',
      code: [
        'print("debug stdout noise")',
        'tpl = """line1',
        'line2"""',
        'return {"lines": len(tpl.splitlines()), "x": inp["x"] * 2}',
      ].join('\n'),
      tests: [{ input: { x: 21 }, expected: { lines: 2, x: 42 } }],
    });
    assert.equal(created.ok, true, `Python creation failed: ${created.error}`);
    assert.equal(created.testsPassed, 1);

    const out = await ctx.tools.execute('py_multiline_printer', { x: 5 });
    assert.deepEqual(out, { lines: 2, x: 10 });

    // 2. Timeout kills runaway Python process cleanly
    const timedOut = await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_python',
      name: 'py_hang',
      purpose: 'Timeout check',
      code: 'import time\ntime.sleep(5)\nreturn {"ok": True}',
      tests: [{ input: {} }],
    });
    assert.equal(timedOut.ok, false);
    assert.match(timedOut.error, /timed out/i);
  } finally {
    runtime.dispose();
  }
});

test('v2.2.0: ContextMemoryBridge protects pinned keys from overwrite and preserves active branch on same-branch switch', () => {
  const mem = new ContextMemoryBridge({ maxContextTokens: 4096 });
  mem.setWorkingMemory('lock', 'v1', { pinned: true });

  const blocked = mem.setWorkingMemory('lock', 'v2');
  assert.equal(blocked.ok, false);
  assert.equal(mem.getWorkingMemory('lock').value, 'v1');

  const forced = mem.setWorkingMemory('lock', 'v2', { force: true });
  assert.equal(forced.ok, true);
  assert.equal(mem.getWorkingMemory('lock').value, 'v2');

  // Switching to the currently active branch must not wipe unsaved edits
  mem.setWorkingMemory('ephemeral', 'keep-me');
  const sw = mem.switchBranch('main');
  assert.equal(sw.ok, true);
  assert.equal(mem.getWorkingMemory('ephemeral').value, 'keep-me');

  // Duplicate branch creation must fail
  assert.equal(mem.createBranch('exp').ok, true);
  assert.equal(mem.createBranch('exp').ok, false);
});

test('v2.2.0: OrganizationInterface validates connect, isolates topology_analyze, and enforces maxActiveTools', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx, { maxActiveTools: 1 });

  try {
    // connect rejects missing nodes
    const badConnect = await ctx.tools.execute('org_manage', {
      action: 'connect',
      params: { from: 'ghost_a', to: 'ghost_b', relation: 'calls' },
    });
    assert.equal(badConnect.ok, false);

    // topology_analyze works without mutating runtime.topologyEngine
    await ctx.tools.execute('org_manage', {
      action: 'add_node',
      params: { id: 'n1', kind: 'agent', role: 'planner' },
    });
    await ctx.tools.execute('org_manage', {
      action: 'add_node',
      params: { id: 'n2', kind: 'agent', role: 'executor' },
    });
    const okConnect = await ctx.tools.execute('org_manage', {
      action: 'connect',
      params: { from: 'n1', to: 'n2', relation: 'delegates', weight: 3 },
    });
    assert.equal(okConnect.ok, true);

    const analysis = await ctx.tools.execute('org_manage', { action: 'topology_analyze' });
    assert.equal(analysis.ok, true);
    assert.equal(analysis.metrics.nodeCount, 2);
    assert.equal(analysis.criticalPath.totalWeight, 3);
    assert.equal(runtime.topologyEngine.nodes.size, 0);

    // model_route error returns structured { ok: false, error } instead of throwing
    const badRoute = await ctx.tools.execute('org_manage', {
      action: 'model_route',
      params: { maxLatencyTier: 'invalid_tier' },
    });
    assert.equal(badRoute.ok, false);
    assert.match(badRoute.error, /maxLatencyTier/i);
  } finally {
    runtime.dispose();
  }
});

test('v2.2.0: McpRpcClient parses multi-line SSE frames and rejects mismatched response IDs', async () => {
  const sseBody = [
    ': keepalive comment',
    'event: message',
    'data: {"jsonrpc":"2.0","id":999,"result":{"wrong":true}}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0",',
    'data: "id":1,"result":{"tools":[]}}',
    '',
  ].join('\n');

  const client = new McpRpcClient({
    serverName: 'sse-test',
    transport: 'streamable-http',
    url: 'http://localhost:9999/mcp',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
      text: async () => sseBody,
    }),
  });

  const res = await client.sendRequest('tools/list', {});
  assert.equal(res.id, 1);
  assert.deepEqual(res.result, { tools: [] });

  assert.throws(() => client.parseResponse({ jsonrpc: '2.0', id: 2, result: {} }, 1), /id mismatch/i);
  assert.throws(() => client.parseResponse({ jsonrpc: '2.0', id: 1 }), /must contain either/i);
});

test('v2.2.0: DshEcosystemBridge handles YAML edge cases and single-pass frontmatter unescaping', () => {
  const bridge = new DshEcosystemBridge();
  const patch = bridge.generatePluginPatch({
    name: 'test-plugin',
    config: {
      flag: 'true',
      num: '42',
      dash: '- item',
      multiline: 'a\nb',
      items: [{ id: 'x', ok: true }],
    },
  });
  assert.match(patch, /flag: 'true'/);
  assert.match(patch, /num: '42'/);
  assert.match(patch, /dash: '- item'/);
  assert.match(patch, /multiline: "a\\nb"/);

  const parsed = bridge.parseSkillFrontmatter(
    '---\nname: "esc\\\\n"\ndescription: "hello \\"world\\""\ntags:\n  - alpha\n  - beta\n---\nBody text'
  );
  assert.equal(parsed.error, null);
  assert.equal(parsed.frontmatter.name, 'esc\\n');
  assert.equal(parsed.frontmatter.description, 'hello "world"');
  assert.deepEqual(parsed.frontmatter.tags, ['alpha', 'beta']);
});

test('v2.2.0: TopologyEngine deduplicates Mermaid IDs and StorageAdapter rejects path traversal', async () => {
  const topo = new TopologyEngine();
  topo.addNode({ id: 'a-b', role: 'first' });
  topo.addNode({ id: 'a_b', role: 'second' });
  topo.addEdge({ from: 'a-b', to: 'a_b', relation: 'links' });
  const mermaid = topo.toMermaid();
  const nodeLines = mermaid.split('\n').filter((l) => l.includes('["'));
  assert.equal(nodeLines.length, 2);
  assert.notEqual(nodeLines[0].trim().split('[')[0], nodeLines[1].trim().split('[')[0]);

  const store = new StorageAdapter();
  await assert.rejects(() => store.set('..', 'k', 1), /Invalid (namespace|key)/);
  await assert.rejects(() => store.set('ns', 'a/b', 1), /Invalid (namespace|key)/);
  await store.set('ns', 'v1..v2', { ok: true });
  assert.deepEqual(await store.get('ns', 'v1..v2'), { ok: true });
});

test('v2.2.0: DependencyResolver tracks enabled check and toEnable in planActivation', () => {
  const reg = new CapabilityRegistry();
  reg.register({
    id: 'disabled_cap',
    name: 'Disabled',
    domain: '基础操作',
    kind: 'tool',
    purpose: 'test',
    state: { registered: true, installed: true, enabled: false, visible: true, authorized: true },
  });
  const resolver = new DependencyResolver({ registry: reg });
  const readiness = resolver.checkReadiness('disabled_cap');
  assert.equal(readiness.ready, false);
  assert.equal(readiness.checks.enabled, false);

  const plan = resolver.planActivation(['disabled_cap']);
  assert.deepEqual(plan.toEnable, ['disabled_cap']);
  assert.equal(plan.canActivateAll, false);
});

test('v2.2.0: CLI rejects invalid --limit/--depth/--transport and renders streamable-http URLs', () => {
  const cli = join(ROOT, 'bin', 'gih-dsh.mjs');

  const mcpListOut = execFileSync(process.execPath, [cli, 'mcp', 'list'], { encoding: 'utf8' });
  assert.ok(!mcpListOut.includes('undefined'), 'mcp list must not print undefined for streamable-http servers');

  assert.throws(
    () => execFileSync(process.execPath, [cli, 'discover', 'sql', '--limit=abc'], { stdio: 'pipe' }),
    /Command failed/
  );
  assert.throws(
    () => execFileSync(process.execPath, [cli, 'inspect', 'cap_discover', '--depth=bogus'], { stdio: 'pipe' }),
    /Command failed/
  );
  assert.throws(
    () => execFileSync(process.execPath, [cli, 'mcp', 'generate', 'srv', '--transport=ftp'], { stdio: 'pipe' }),
    /Command failed/
  );
});

test('v2.2.0: Inspector renderer handles unknown guard mode, ARIA attributes, and object blackboard values', () => {
  const html = renderInspectorHtml({
    totalCapabilities: 1,
    domainCount: 1,
    guard: { mode: 'unknown-mode', stepCount: 1, maxSteps: 10 },
    blackboard: [{ key: 'k', author: 'a', status: 'active', ts: 'now', value: { nested: 1 } }],
  });
  assert.ok(html.includes('badge deny">guard: unknown-mode'));
  assert.ok(html.includes('role="tabpanel"'));
  assert.ok(html.includes('aria-controls="panel-capabilities"'));
  assert.ok(html.includes('formatValue(b.value)'));
});

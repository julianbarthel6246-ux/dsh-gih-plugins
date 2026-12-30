import test from 'node:test';
import assert from 'node:assert/strict';

import { createStandaloneHost, createGihRuntime, McpRpcClient, McpBridge } from '../../src/index.js';

test('Meta-tool org_knowledge_query returns 1-hop related_graph edges from knowledge/graph.json', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx);

  const res = await ctx.tools.execute('org_knowledge_query', {
    query: '黑板 协作 stigmergy',
    limit: 3,
    includeGraph: true,
  });
  assert.ok(res.entries.length > 0);
  const withGraph = res.entries.find((e) => Array.isArray(e.related_graph) && e.related_graph.length > 0);
  assert.ok(withGraph, 'Expected at least one matched entry to include 1-hop related_graph edges');
  assert.ok(withGraph.related_graph[0].target);
  assert.ok(withGraph.related_graph[0].relation);

  runtime.dispose();
});

test('Meta-tool org_manage directly exposes topology_analyze, plan_activation, suggest_alternatives, model_route, model_verify_pair, and ledger_verify', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx);

  // Build topology via meta-tool and analyze it via TopologyEngine
  await ctx.tools.execute('org_manage', { action: 'add_node', params: { id: 'root', kind: 'coordinator', role: 'main', depth: 0 } });
  await ctx.tools.execute('org_manage', { action: 'add_node', params: { id: 'worker1', kind: 'subagent', role: 'analyst', depth: 1 } });
  await ctx.tools.execute('org_manage', { action: 'connect', params: { from: 'root', to: 'worker1', relation: 'delegates' } });

  const analyzed = await ctx.tools.execute('org_manage', { action: 'topology_analyze' });
  assert.equal(analyzed.ok, true);
  assert.equal(analyzed.cycles.hasCycles, false);
  assert.deepEqual(analyzed.topologicalOrder, ['root', 'worker1']);
  assert.match(analyzed.mermaid, /flowchart TD/);

  // DependencyResolver via meta-tool
  const plan = await ctx.tools.execute('org_manage', {
    action: 'plan_activation',
    params: { ids: ['data.sql.duckdb'] },
  });
  assert.equal(plan.ok, true);
  assert.ok(Array.isArray(plan.plan.steps));

  const alts = await ctx.tools.execute('org_manage', {
    action: 'suggest_alternatives',
    params: { id: 'data.sql.duckdb' },
  });
  assert.equal(alts.ok, true);
  assert.ok(alts.alternatives.length > 0);

  // MultiModelRouter via meta-tool
  const routed = await ctx.tools.execute('org_manage', {
    action: 'model_route',
    params: { profile: 'reasoning', minContextWindow: 64000 },
  });
  assert.equal(routed.ok, true);
  assert.ok(routed.route.primary.id);

  const pair = await ctx.tools.execute('org_manage', {
    action: 'model_verify_pair',
    params: { primaryModelId: routed.route.primary.id },
  });
  assert.equal(pair.ok, true);
  assert.notEqual(pair.pair.verifier.family, pair.pair.primary.family);

  // EventLedger verification via meta-tool
  const ledger = await ctx.tools.execute('org_manage', { action: 'ledger_verify' });
  assert.equal(ledger.ok, true);
  assert.equal(ledger.chain.valid, true);
  assert.ok(ledger.stats.totalEvents >= 1);

  runtime.dispose();
});

test('Meta-tool cap_create supports trusted ephemeral_python fixture with self-tests and live execution', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx, { allowTrustedLocalScripts: true, ephemeralTimeoutMs: 3000 });

  const created = await ctx.tools.execute('cap_create', {
    kind: 'ephemeral_python',
    name: 'py_stats_calc',
    purpose: '使用 Python 统计数值列表的和与平方和',
    code: [
      'vals = inp.get("values", [])',
      'return {"sum": sum(vals), "sq_sum": sum(x * x for x in vals)}',
    ].join('\n'),
    tests: [
      { input: { values: [1, 2, 3] }, expected: { sum: 6, sq_sum: 14 } },
    ],
  });
  assert.equal(created.ok, true);
  assert.equal(created.kind, 'ephemeral_python');
  assert.equal(created.testsPassed, 1);

  const out = await ctx.tools.execute('py_stats_calc', { input: { values: [3, 4] } });
  assert.deepEqual(out, { sum: 7, sq_sum: 25 });

  // Failing self-test is rejected without registering
  const bad = await ctx.tools.execute('cap_create', {
    kind: 'ephemeral_python',
    name: 'py_broken',
    purpose: '故意失败的 Python 脚本',
    code: 'return {"v": 999}',
    tests: [{ input: {}, expected: { v: 1 } }],
  });
  assert.equal(bad.ok, false);
  assert.equal(runtime.registry.get('py_broken'), undefined);

  runtime.dispose();
  assert.equal(runtime.factory.listEphemeral().length, 0);
});

test('McpRpcClient communicates over real stdio child-process JSON-RPC 2.0 transport', async () => {
  const serverScript = `
    process.stdin.setEncoding('utf8');
    let buf = '';
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id === undefined) continue;
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'stdio-echo', version: '1.0.0' } } }) + '\\n');
        } else if (msg.method === 'tools/list') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping', description: 'Ping over stdio', inputSchema: { type: 'object' } }] } }) + '\\n');
        } else if (msg.method === 'tools/call') {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'pong:' + (msg.params?.arguments?.x || '') }] } }) + '\\n');
        }
      }
    });
  `;

  const client = new McpRpcClient({
    serverName: 'stdio-echo',
    transport: 'stdio',
    command: process.execPath,
    args: ['-e', serverScript],
    mcpBridge: new McpBridge(),
    timeoutMs: 3000,
  });

  try {
    const init = await client.initialize();
    assert.equal(init.serverInfo.name, 'stdio-echo');

    const listed = await client.listTools();
    assert.equal(listed.tools.length, 1);
    assert.equal(listed.drift.drifted, false);

    const called = await client.callTool('ping', { x: 'live-stdio' });
    assert.equal(called.content[0].text, 'pong:live-stdio');
  } finally {
    await client.close();
  }
});

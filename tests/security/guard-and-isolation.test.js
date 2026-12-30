import test from 'node:test';
import assert from 'node:assert/strict';

import { createStandaloneHost, createGihRuntime, LightGuard } from '../../src/index.js';

test('LightGuard respects exploratory vs balanced credential path policy including exact directory & Windows paths', () => {
  const exploratory = new LightGuard({ mode: 'exploratory', maxSteps: 10 });
  assert.equal(
    exploratory.checkToolExecution({ name: 'read_file', args: { path: '/home/user/.ssh/id_rsa' } }).kind,
    'allow'
  );

  const balanced = new LightGuard({ mode: 'balanced', maxSteps: 10 });
  const sensitiveCases = [
    { path: '/home/user/.ssh/id_rsa' },
    { path: '/home/user/.ssh' },
    { path: '/app/.credentials.yaml' },
    { path: 'C:\\Users\\alice\\.ssh\\id_rsa' },
    { nested: { target: '/etc/service/.aws/credentials' } },
  ];
  for (const args of sensitiveCases) {
    const res = balanced.checkToolExecution({ name: 'read_file', args });
    assert.equal(res.kind, 'deny', `Expected deny for ${JSON.stringify(args)}`);
    assert.match(res.reason, /sensitive credential path/i);
  }
});

test('LightGuard handles circular args and BigInt without throwing', () => {
  const guard = new LightGuard({ mode: 'balanced', maxSteps: 10 });
  const circular = { count: 42n, path: '/home/user/.ssh' };
  circular.self = circular;
  const res = guard.checkToolExecution({ name: 'read_file', args: circular });
  assert.equal(res.kind, 'deny');
});

test('LightGuard enforces step budget without charging denied calls, plus recursion depth', () => {
  const guard = new LightGuard({ mode: 'balanced', maxSteps: 2, maxSubagentDepth: 2 });

  assert.equal(guard.checkToolExecution({ name: 't1', depth: 1 }).kind, 'allow');
  assert.equal(guard.getStatus().stepCount, 1);

  // Denied call must not consume step budget
  const depthDeny = guard.checkToolExecution({ name: 't2', depth: 3 });
  assert.equal(depthDeny.kind, 'deny');
  assert.match(depthDeny.reason, /recursion depth/i);
  assert.equal(guard.getStatus().stepCount, 1);

  // Second allowed call consumes step 2
  assert.equal(guard.checkToolExecution({ name: 't2_ok', depth: 0 }).kind, 'allow');
  assert.equal(guard.getStatus().stepCount, 2);

  // 3rd allowed attempt exceeds maxSteps (2)
  const budgetDeny = guard.checkToolExecution({ name: 't3', depth: 0 });
  assert.equal(budgetDeny.kind, 'deny');
  assert.match(budgetDeny.reason, /Step budget exceeded/i);
  assert.equal(guard.getStatus().stepCount, 2);

  const spawnDenied = guard.checkSubagentSpawn(2);
  assert.equal(spawnDenied.allowed, false);
});

test('Trusted VM fixture omits direct globals, enforces timeout, and rejects failed self-tests', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx, { allowTrustedLocalScripts: true, ephemeralTimeoutMs: 120 });

  try {
    // 1. Host process/require unavailable inside VM sandbox
    const escapeAttempt = await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_script',
      name: 'escape_probe',
      purpose: '尝试读取宿主 process',
      code: 'return { hasProcess: typeof process !== "undefined", hasRequire: typeof require !== "undefined" };',
      tests: [{ input: {}, expected: { hasProcess: false, hasRequire: false } }],
    });
    assert.equal(escapeAttempt.ok, true);

    // 2. Infinite loop terminated by timeout during self-test
    const timeoutAttempt = await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_script',
      name: 'infinite_loop',
      purpose: '测试超时熔断',
      code: 'while (true) {}',
      tests: [{ input: {} }],
    });
    assert.equal(timeoutAttempt.ok, false);
    assert.match(timeoutAttempt.error, /timed out/i);

    // 3. Failing self-test prevents tool registration
    const badTest = await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_script',
      name: 'broken_adder',
      purpose: '故意写错的加法',
      code: 'return { sum: input.a - input.b };',
      tests: [{ input: { a: 2, b: 3 }, expected: { sum: 5 } }],
    });
    assert.equal(badTest.ok, false);
    assert.equal(runtime.registry.get('broken_adder'), undefined);
  } finally {
    runtime.dispose();
  }
  assert.equal(runtime.factory.listEphemeral().length, 0);
});

test('Unauthorized capability in registry is denied by tools/pre-execute hook', async () => {
  const ctx = createStandaloneHost();
  const runtime = createGihRuntime(ctx, { guardMode: 'exploratory' });

  try {
    runtime.adapter.registerTool({
      name: 'restricted_op',
      description: '受限外部写操作',
      execute: async () => ({ executed: true }),
    });
    runtime.registry.register({
      id: 'restricted_op',
      name: 'restricted_op',
      domain: '系统自动化',
      kind: 'tool',
      purpose: '受限测试工具',
      state: { registered: true, installed: true, enabled: true, visible: true, authorized: false },
    });

    await assert.rejects(
      () => ctx.tools.execute('restricted_op', {}),
      /not authorized/i
    );
  } finally {
    runtime.dispose();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { HarnessError, ToolCallId } from '@deepseek-ai/dsh-llm';
import { SessionId, checkSessionLog } from '@deepseek-ai/dsh-session';
import { SessionDataService, ArraySessionData } from '@deepseek-ai/dsh-session-data';
import SessionStore, { pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools';
import * as nativeRegistry from '@deepseek-ai/dsh-tool-registry-native';
import * as guardPlugin from '../lib/index.js';
import {
  SideEffectTracker,
  classifySideEffectOutcome,
  computeCallLockKey,
  SIDE_EFFECT_RETRY_BLOCKED,
} from '../lib/index.js';

class MemorySessionDataService extends SessionDataService {
  async createData(header, options = {}) {
    return new ArraySessionData(
      checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'),
      this,
    );
  }
}

function makeCall(id, name, args) {
  return { type: 'tool-call', id: ToolCallId(id), name, arguments: JSON.stringify(args) };
}

async function createRuntime() {
  const ctx = new Context();
  await ctx.plugin(MemorySessionDataService).await();
  await ctx.plugin(SessionStore).await();
  await ctx.plugin(SessionProjectionRegistry).await();
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(ToolsService).await();
  await ctx.plugin(nativeRegistry).await();

  const data = await ctx.sessionData.create(SessionId('sess-guard-1'));
  const session = ctx.sessions.prepare(data, { mode: 'create' });
  ctx.sessions.enter(session);
  ctx.sessions.announce(session);

  const agent = { id: session.id, session };
  return { ctx, session, agent };
}

test('unit: canonical lock key & tri-state classification', () => {
  const k1 = computeCallLockKey('deploy', { b: 2, a: 1 });
  const k2 = computeCallLockKey('deploy', { a: 1, b: 2 });
  assert.equal(k1, k2, 'canonical key order should produce identical lock keys');

  const idem1 = computeCallLockKey('deploy', { idempotency_key: 'req-42', payload: 1 });
  const idem2 = computeCallLockKey('deploy', { idempotency_key: 'req-42', payload: 2 });
  const idem3 = computeCallLockKey('deploy', { idempotency_key: 'req-43', payload: 1 });
  assert.equal(idem1, idem2, 'explicit idempotency_key pins the lock identity');
  assert.notEqual(idem1, idem3, 'distinct idempotency_key produces a distinct lock');

  assert.equal(classifySideEffectOutcome({ isError: false }), 'CONFIRMED_APPLIED');
  assert.equal(
    classifySideEffectOutcome({ isError: true, errorCode: 'ABORTED_BEFORE_DISPATCH' }),
    'CONFIRMED_NOT_APPLIED',
  );
  assert.equal(
    classifySideEffectOutcome({ isError: true, errorCode: 'TOOL_TIMEOUT' }),
    'UNKNOWN_OR_PARTIAL',
  );
  assert.equal(
    classifySideEffectOutcome({ isError: true, errorCode: 'ABORTED' }),
    'UNKNOWN_OR_PARTIAL',
  );
  assert.equal(
    classifySideEffectOutcome({ isError: true, errorMessage: 'socket hang up while posting' }),
    'UNKNOWN_OR_PARTIAL',
  );

  // P1-3a: circular object & BigInt arguments must not crash computeCallLockKey
  const circular = { a: 1n };
  circular.self = circular;
  const circKey = computeCallLockKey('deploy', circular);
  assert.match(circKey, /^deploy:[0-9a-f]{12}$/);

  // P1-3b: ordinary test/application error strings ("assertion aborted", "partial write failed") stay CONFIRMED_NOT_APPLIED
  assert.equal(
    classifySideEffectOutcome({ isError: true, errorMessage: 'assertion aborted in test_auth' }),
    'CONFIRMED_NOT_APPLIED',
  );
  assert.equal(
    classifySideEffectOutcome({ isError: true, errorMessage: 'partial write failed validation before commit' }),
    'CONFIRMED_NOT_APPLIED',
  );

  // TTL expiry check
  const tracker = new SideEffectTracker({
    guardedTools: ['deploy'],
    readonlyTools: ['read'],
    reconcileTools: ['read'],
    blockAppliedDuplicates: false,
    lockTtlMs: 1000,
    treatUnknownErrorsAsAmbiguous: false,
  });
  tracker.observeResult('deploy', { id: 1 }, 'c1', { isError: true, errorCode: 'TOOL_TIMEOUT' }, 1000);
  assert.equal(tracker.checkBeforeDispatch('deploy', { id: 1 }, 1500).blocked, true);
  assert.equal(tracker.checkBeforeDispatch('deploy', { id: 1 }, 2500).blocked, false);
});

test('real-Cordis fault injection: timeout -> UNKNOWN_OR_PARTIAL -> monotonic block -> read reconcile -> retry succeeds', async () => {
  const { ctx, session, agent } = await createRuntime();
  try {
    await ctx
      .plugin(guardPlugin, {
        enabled: true,
        guardedTools: ['deploy_release', 'bash'],
        reconcileTools: ['read'],
        readonlyTools: ['read'],
        persistPluginRecords: true,
      })
      .await();

    let deployExecutions = 0;
    let shouldTimeout = true;

    ctx.tools.register(
      defineTool({
        name: 'deploy_release',
        description: 'Mutating deployment tool',
        parameters: {
          version: { type: 'string', required: true },
          idempotency_key: { type: 'string' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { ok: { type: 'boolean', required: true } },
          },
          render: () => [{ type: 'text', text: 'deployed' }],
        },
        async execute() {
          deployExecutions += 1;
          if (shouldTimeout) {
            throw new HarnessError('deploy timed out after dispatch', 'TOOL_TIMEOUT');
          }
          return { ok: true };
        },
      }),
    );

    ctx.tools.register(
      defineTool({
        name: 'read',
        description: 'Read-only status inspection tool',
        parameters: { path: { type: 'string', required: true } },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { status: { type: 'string', required: true } },
          },
          render: () => [{ type: 'text', text: 'not_applied' }],
        },
        isConcurrencySafe: () => true,
        async execute() {
          return { status: 'not_applied' };
        },
      }),
    );

    // Even a permissive outer tools/pre-execute returning allow CANNOT bypass monotonic ctx.tools.guard()!
    ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }), { prepend: true });

    const ac = new AbortController();

    // 1. Healthy read call injects ZERO additionalContexts
    const r0 = await ctx.tools.execute({
      calls: [makeCall('c0', 'read', { path: 'status.json' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(r0.results[0].result.isError, false);
    assert.equal(r0.additionalContexts.length, 0, 'healthy read must inject 0 contexts');

    // 2. First deploy call times out -> UNKNOWN_OR_PARTIAL + 1 concise notice
    const r1 = await ctx.tools.execute({
      calls: [makeCall('c1', 'deploy_release', { version: 'v1.2.3' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(r1.results[0].result.isError, true);
    assert.equal(deployExecutions, 1);
    assert.equal(r1.additionalContexts.length, 1);
    assert.match(r1.additionalContexts[0].content[0].text, /UNKNOWN_OR_PARTIAL/);

    // 3. Immediate blind duplicate retry -> BLOCKED FAIL-CLOSED with structured recovery guidance
    shouldTimeout = false;
    const r2 = await ctx.tools.execute({
      calls: [makeCall('c2', 'deploy_release', { version: 'v1.2.3' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(r2.results[0].result.isError, true);
    assert.equal(r2.results[0].result.error.info?.code, SIDE_EFFECT_RETRY_BLOCKED);
    assert.equal(deployExecutions, 1, 'blocked duplicate must NOT re-execute tool body');
    assert.match(r2.results[0].result.error.message, /Reconcile state first.*read/i);
    assert.match(r2.results[0].result.error.message, /if supported by this tool/i);

    // 4. Fresh idempotency_key is allowed as a distinct operation (0 extra contexts on healthy success!)
    const rDistinct = await ctx.tools.execute({
      calls: [makeCall('c2b', 'deploy_release', { version: 'v1.2.3', idempotency_key: 'fresh-op-2' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(rDistinct.results[0].result.isError, false);
    assert.equal(deployExecutions, 2);
    assert.equal(rDistinct.additionalContexts.length, 0, 'healthy side-effect call must inject 0 contexts');

    // 5. Reconcile via read tool -> clears UNKNOWN_OR_PARTIAL lock for original call
    const r3 = await ctx.tools.execute({
      calls: [makeCall('c3', 'read', { path: 'deploy.status' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(r3.results[0].result.isError, false);

    // 6. Retry of original deploy call now succeeds cleanly!
    const r4 = await ctx.tools.execute({
      calls: [makeCall('c4', 'deploy_release', { version: 'v1.2.3' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(r4.results[0].result.isError, false);
    assert.equal(deployExecutions, 3);
    assert.equal(r4.additionalContexts.length, 0);

    // 6b. P1-3c regression: a same-batch read dispatched BEFORE a timed-out deploy MUST NOT reconcile the new lock!
    shouldTimeout = true;
    const rBatch = await ctx.tools.execute({
      calls: [
        makeCall('cb1', 'deploy_release', { version: 'v2.0.0' }),
        makeCall('cb2', 'read', { path: 'unrelated.txt' }),
      ],
      agent,
      signal: ac.signal,
    });
    assert.equal(rBatch.results[0].result.isError, true);
    assert.equal(rBatch.results[1].result.isError, false);
    // Simulate same-batch causal order via tracker directly too (in native sequential/parallel batch, check retry is blocked when dispatched concurrently)
    const batchTracker = new SideEffectTracker({
      guardedTools: ['deploy_release'],
      readonlyTools: ['read'],
      reconcileTools: ['read'],
      blockAppliedDuplicates: false,
      lockTtlMs: 300_000,
      treatUnknownErrorsAsAmbiguous: false,
    });
    batchTracker.noteDispatch('p-deploy');
    batchTracker.noteDispatch('p-read');
    batchTracker.observeResult('deploy_release', { version: 'v2.0.0' }, 'p-deploy', {
      isError: true,
      errorCode: 'TOOL_TIMEOUT',
    });
    const parallelRead = batchTracker.observeResult('read', { path: 'x' }, 'p-read', { isError: false });
    assert.equal(parallelRead.kind, 'none', 'same-batch read dispatched before lock creation must NOT clear lock');
    assert.equal(batchTracker.checkBeforeDispatch('deploy_release', { version: 'v2.0.0' }).blocked, true);
    // Subsequent read dispatched AFTER lock creation DOES reconcile it!
    batchTracker.noteDispatch('p-read-after');
    const afterRead = batchTracker.observeResult('read', { path: 'x' }, 'p-read-after', { isError: false });
    assert.equal(afterRead.kind, 'reconciled');
    assert.equal(batchTracker.checkBeforeDispatch('deploy_release', { version: 'v2.0.0' }).blocked, false);

    // 7. Verify persisted plugin records are ignorable & replay-safe!
    const events = await session.readEvents();
    const pluginRecs = events.map((e) => pluginRecordOf(e)).filter(Boolean);
    assert.ok(pluginRecs.length >= 3, 'should persist state-updated, retry-blocked, and reconciled records');
    const replayCheck = checkSessionLog(session.id, session.header, events, undefined, 'snapshot');
    assert.equal(replayCheck.events.length, events.length);
  } finally {
    await ctx.fiber.dispose();
  }
});

test('toggle isolation: enabled=false mounts zero guards and zero overhead', async () => {
  const { ctx, agent } = await createRuntime();
  try {
    await ctx.plugin(guardPlugin, { enabled: false }).await();
    let count = 0;
    ctx.tools.register(
      defineTool({
        name: 'bash',
        description: 'shell',
        parameters: { cmd: { type: 'string', required: true } },
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        async execute() {
          count += 1;
          if (count === 1) throw new HarnessError('timeout', 'TOOL_TIMEOUT');
          return { ok: true };
        },
      }),
    );

    const ac = new AbortController();
    await ctx.tools.execute({
      calls: [makeCall('d1', 'bash', { cmd: 'echo hi' })],
      agent,
      signal: ac.signal,
    });
    const r2 = await ctx.tools.execute({
      calls: [makeCall('d2', 'bash', { cmd: 'echo hi' })],
      agent,
      signal: ac.signal,
    });
    assert.equal(r2.results[0].result.isError, false, 'disabled plugin must not block retry');
    assert.equal(count, 2);
  } finally {
    await ctx.fiber.dispose();
  }
});

/**
 * @module dsh-plugin-gih-side-effect-guard
 * Independent DeepSeek Harness plugin implementing tri-state side-effect tracking
 * (CONFIRMED_APPLIED / CONFIRMED_NOT_APPLIED / UNKNOWN_OR_PARTIAL) with a monotonic
 * `ctx.tools.guard()` duplicate-retry blocker and structured compliant recovery guidance.
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { boundContextSummary, createUserMessage, type ContextFormed, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools';
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store';
import {
  DEFAULT_GUARDED_TOOLS,
  DEFAULT_READONLY_TOOLS,
  DEFAULT_RECONCILE_TOOLS,
  SideEffectTracker,
  classifySideEffectOutcome,
  computeCallLockKey,
  type SideEffectRecord,
  type SideEffectState,
  type ToolOutcomeInfo,
} from './state.js';

export {
  DEFAULT_GUARDED_TOOLS,
  DEFAULT_READONLY_TOOLS,
  DEFAULT_RECONCILE_TOOLS,
  SideEffectTracker,
  classifySideEffectOutcome,
  computeCallLockKey,
  type SideEffectRecord,
  type SideEffectState,
  type ToolOutcomeInfo,
};

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'gih-side-effect-guard': {
      kind: 'gih-side-effect-guard';
    } & ContextFormed;
  }
}

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:gih-guard/state': {
      event: 'state-updated' | 'reconciled' | 'retry-blocked';
      toolName: string;
      lockKey?: string;
      state?: SideEffectState;
      clearedKeys?: readonly string[];
      reason?: string;
    };
  }
}

/** Cordis plugin name. */
export const name = 'gih-side-effect-guard';

/** Required Cordis services (optional services resolved via `ctx.get`). */
export const inject = ['tools'];

/** Structured error code recorded when a blind duplicate retry is blocked fail-closed. */
export const SIDE_EFFECT_RETRY_BLOCKED = 'SIDE_EFFECT_RETRY_BLOCKED';

/** Plugin configuration. */
export interface Config {
  /** Master toggle for clean A/B ablation. Defaults to true. */
  enabled?: boolean;
  /** Tool names or `*`-wildcards treated as potentially side-effecting. */
  guardedTools?: string[];
  /** Tool names or `*`-wildcards explicitly exempt as read-only. */
  readonlyTools?: string[];
  /** Successful read/status tools that reconcile active UNKNOWN_OR_PARTIAL locks. */
  reconcileTools?: string[];
  /** Also block identical retries of already CONFIRMED_APPLIED calls. Defaults to false. */
  blockAppliedDuplicates?: boolean;
  /** Time-to-live in milliseconds for active side-effect locks. Defaults to 300000 (5 min). */
  lockTtlMs?: number;
  /** Treat unclassified tool errors as UNKNOWN_OR_PARTIAL. Defaults to false. */
  treatUnknownErrorsAsAmbiguous?: boolean;
  /** Append ignorable `plugin:gih-guard/state` session records when a live session exists. Defaults to true. */
  persistPluginRecords?: boolean;
}

export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  guardedTools: z.array(z.string()).default([...DEFAULT_GUARDED_TOOLS]),
  readonlyTools: z.array(z.string()).default([...DEFAULT_READONLY_TOOLS]),
  reconcileTools: z.array(z.string()).default([...DEFAULT_RECONCILE_TOOLS]),
  blockAppliedDuplicates: z.boolean().default(false),
  lockTtlMs: z.number().min(0).default(300_000),
  treatUnknownErrorsAsAmbiguous: z.boolean().default(false),
  persistPluginRecords: z.boolean().default(true),
});

function extractOutcome(result: Readonly<ToolExecutionResult>): ToolOutcomeInfo {
  if (!result.isError) return { isError: false };
  return {
    isError: true,
    errorCode: result.error.info?.code,
    errorMessage: result.error.message,
  };
}

function tryPersist(
  exec: Readonly<ToolExecution>,
  persistEnabled: boolean,
  payload: {
    event: 'state-updated' | 'reconciled' | 'retry-blocked';
    toolName: string;
    lockKey?: string;
    state?: SideEffectState;
    clearedKeys?: readonly string[];
    reason?: string;
  },
): void {
  if (!persistEnabled || !exec.agent?.session) return;
  try {
    appendPluginRecord(exec.agent.session, 'plugin:gih-guard/state', payload);
  } catch {
    // Session may be unentered, read-only, or independent; never disrupt tool execution.
  }
}

function buildAmbiguousNotice(
  toolName: string,
  lockKey: string,
  reconcileTools: readonly string[],
): UserMessage {
  const hint = reconcileTools.slice(0, 4).join(', ');
  const text = `[gih-side-effect-guard] Tool "${toolName}" outcome is UNKNOWN_OR_PARTIAL (id=${lockKey}). Do not blind-retry; inspect/reconcile state first (${hint}).`;
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'gih-side-effect-guard',
      form: 'notice',
      summary: boundContextSummary(`${toolName} outcome UNKNOWN_OR_PARTIAL (${lockKey})`),
    },
  });
}

/**
 * Subscribe opportunistically to `agent/disposed` without requiring `@deepseek-ai/dsh-agent`
 * as a hard peer dependency (keeps `gih-side-effect-guard` runnable in tool-only profiles).
 */
function onOptionalAgentDisposed(
  ctx: Context,
  listener: (payload: { agent?: object }) => void,
): () => void {
  const bus = ctx as unknown as {
    on(event: string, cb: (payload: { agent?: object }) => void): () => void;
  };
  return bus.on('agent/disposed', listener);
}

/**
 * Mount the tri-state side-effect & idempotency guard on `ctx.tools`.
 * Strictly zero tokens injected on healthy calls; monotonic `ctx.tools.guard()` never weakens host approval.
 */
export function apply(ctx: Context, rawConfig: Config = {}): void {
  const enabled = rawConfig.enabled ?? true;
  if (!enabled) return;

  const options = {
    guardedTools: rawConfig.guardedTools ?? [...DEFAULT_GUARDED_TOOLS],
    readonlyTools: rawConfig.readonlyTools ?? [...DEFAULT_READONLY_TOOLS],
    reconcileTools: rawConfig.reconcileTools ?? [...DEFAULT_RECONCILE_TOOLS],
    blockAppliedDuplicates: rawConfig.blockAppliedDuplicates ?? false,
    lockTtlMs: rawConfig.lockTtlMs ?? 300_000,
    treatUnknownErrorsAsAmbiguous: rawConfig.treatUnknownErrorsAsAmbiguous ?? false,
  };
  const persistPluginRecords = rawConfig.persistPluginRecords ?? true;

  const trackersByAgent = new WeakMap<object, SideEffectTracker>();
  const standaloneTracker = new SideEffectTracker(options);

  function trackerFor(exec: Readonly<ToolExecution>): SideEffectTracker {
    if (!exec.agent) return standaloneTracker;
    let tracker = trackersByAgent.get(exec.agent);
    if (!tracker) {
      tracker = new SideEffectTracker(options);
      trackersByAgent.set(exec.agent, tracker);
    }
    return tracker;
  }

  ctx.effect(function* () {
    // 1. Monotonic fail-closed guard (evaluated AFTER tools/pre-execute & approval; never weakens host policy)
    yield ctx.tools.guard((exec) => {
      const tracker = trackerFor(exec);
      // Record causal dispatch sequence for every call so same-batch parallel reads cannot wipe locks created later
      tracker.noteDispatch(exec.callId);
      const verdict = tracker.checkBeforeDispatch(exec.name, exec.arguments);
      if (!verdict.blocked) return undefined;
      tryPersist(exec, persistPluginRecords, {
        event: 'retry-blocked',
        toolName: exec.name,
        lockKey: verdict.record.key,
        state: verdict.record.state,
        reason: verdict.record.reason,
      });
      return {
        reason: verdict.recoveryHint,
        info: {
          name: 'GihSideEffectGuardError',
          code: SIDE_EFFECT_RETRY_BLOCKED,
          reason: verdict.recoveryHint,
        },
      };
    });

    // 2. Post-execute waterfall: ALWAYS delegates via next(); injects 1 terse notice ONLY on UNKNOWN_OR_PARTIAL
    yield ctx.on('tools/post-execute', async (exec, result, next) => {
      const downstream = await next();
      const tracker = trackerFor(exec);
      if (!tracker.isGuardedTool(exec.name)) return downstream;
      const outcome = extractOutcome(result);
      if (outcome.errorCode === SIDE_EFFECT_RETRY_BLOCKED) return downstream;
      const state = classifySideEffectOutcome(outcome, options.treatUnknownErrorsAsAmbiguous);
      if (state !== 'UNKNOWN_OR_PARTIAL') return downstream;
      const lockKey = computeCallLockKey(exec.name, exec.arguments);
      const notice = buildAmbiguousNotice(exec.name, lockKey, options.reconcileTools);
      return {
        ...downstream,
        additionalContexts: [notice, ...(downstream.additionalContexts ?? [])],
      };
    });

    // 3. Frozen final result observer: updates tri-state lattice and clears locks upon reconciliation
    yield ctx.on('tools/result', (exec, result) => {
      try {
        const tracker = trackerFor(exec);
        const update = tracker.observeResult(
          exec.name,
          exec.arguments,
          exec.callId,
          extractOutcome(result),
        );
        if (update.kind === 'updated' && update.record) {
          tryPersist(exec, persistPluginRecords, {
            event: 'state-updated',
            toolName: exec.name,
            lockKey: update.record.key,
            state: update.record.state,
            reason: update.record.reason,
          });
        } else if (update.kind === 'reconciled' && update.clearedKeys) {
          tryPersist(exec, persistPluginRecords, {
            event: 'reconciled',
            toolName: exec.name,
            clearedKeys: update.clearedKeys,
          });
        }
      } catch (error) {
        ctx.logger.warn('gih-side-effect-guard: result observer error: %o', error);
      }
    });

    // 4. Eager per-agent tracker cleanup on agent disposal (when agents service is mounted)
    yield onOptionalAgentDisposed(ctx, (payload) => {
      try {
        if (payload?.agent) {
          trackersByAgent.get(payload.agent)?.clear();
          trackersByAgent.delete(payload.agent);
        }
      } catch {
        // Ignore cleanup errors.
      }
    });

    yield () => {
      standaloneTracker.clear();
    };
  }, 'gih-side-effect-guard lifecycle');
}

export default { name, inject, Config, apply };

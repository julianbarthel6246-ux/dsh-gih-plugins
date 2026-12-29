/**
 * @module dsh-plugin-gih-side-effect-guard
 * Independent DeepSeek Harness plugin implementing tri-state side-effect tracking
 * (CONFIRMED_APPLIED / CONFIRMED_NOT_APPLIED / UNKNOWN_OR_PARTIAL) with a monotonic
 * `ctx.tools.guard()` duplicate-retry blocker and structured compliant recovery guidance.
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type ContextFormed } from '@deepseek-ai/dsh-llm';
import { DEFAULT_GUARDED_TOOLS, DEFAULT_READONLY_TOOLS, DEFAULT_RECONCILE_TOOLS, SideEffectTracker, classifySideEffectOutcome, computeCallLockKey, type SideEffectRecord, type SideEffectState, type ToolOutcomeInfo } from './state.js';
export { DEFAULT_GUARDED_TOOLS, DEFAULT_READONLY_TOOLS, DEFAULT_RECONCILE_TOOLS, SideEffectTracker, classifySideEffectOutcome, computeCallLockKey, type SideEffectRecord, type SideEffectState, type ToolOutcomeInfo, };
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
export declare const name = "gih-side-effect-guard";
/** Required Cordis services (optional services resolved via `ctx.get`). */
export declare const inject: string[];
/** Structured error code recorded when a blind duplicate retry is blocked fail-closed. */
export declare const SIDE_EFFECT_RETRY_BLOCKED = "SIDE_EFFECT_RETRY_BLOCKED";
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
export declare const Config: z<Config>;
/**
 * Mount the tri-state side-effect & idempotency guard on `ctx.tools`.
 * Strictly zero tokens injected on healthy calls; monotonic `ctx.tools.guard()` never weakens host approval.
 */
export declare function apply(ctx: Context, rawConfig?: Config): void;
declare const _default: {
    name: string;
    inject: string[];
    Config: z<Config>;
    apply: typeof apply;
};
export default _default;

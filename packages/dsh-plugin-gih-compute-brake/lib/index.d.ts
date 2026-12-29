/**
 * @module dsh-plugin-gih-compute-brake
 * Independent DeepSeek Harness plugin: non-identical stagnation detector
 * (consecutive failures, stagnant A<->B oscillation, same-file edit churn),
 * external BATS budget governor (steps, tool calls, total/reasoning tokens),
 * and served_model drift guard.
 * Strictly zero tokens injected on healthy turns below thresholds.
 * Note: per-tool counting tracks top-level model-direct calls (nested PTC sub-calls are excluded).
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type ContextFormed } from '@deepseek-ai/dsh-llm';
import { ComputeBrakeTracker, extractEditedFilePath, normalizeOscillationWindow, type BrakeSignal, type ComputeBrakeConfig, type ObservedUsage } from './detector.js';
export { ComputeBrakeTracker, extractEditedFilePath, normalizeOscillationWindow, type BrakeSignal, type ComputeBrakeConfig, type ObservedUsage, };
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'gih-compute-brake': {
            kind: 'gih-compute-brake';
        } & ContextFormed;
    }
}
declare module '@deepseek-ai/dsh-session' {
    interface PluginRecordMap {
        'plugin:gih-brake/event': {
            severity: 'soft' | 'hard';
            category: 'stagnation' | 'budget' | 'model-drift';
            code: string;
            message: string;
            steps: number;
            toolCalls: number;
            totalTokens: number;
            reasoningTokens: number;
        };
    }
}
/** Cordis plugin name. */
export declare const name = "gih-compute-brake";
/** Required Cordis services. */
export declare const inject: string[];
/** Plugin configuration. */
export interface Config {
    /** Master toggle for clean A/B ablation. Defaults to true. */
    enabled?: boolean;
    /** Consecutive failing tool calls (even across differing tools/args) before soft stagnation notice. Default 4. */
    maxConsecutiveFailures?: number;
    /** Even window length (>= 4) for detecting stagnant A->B->A->B oscillation. Default 6. */
    oscillationWindow?: number;
    /** Consecutive edits to the same normalized file path without passing read/test verification. Default 4. */
    maxSameFileEditsWithoutReadOrTest?: number;
    /** Total stagnation hits before hard brake halts the loop (0 disables hard stagnation stop). Default 3. */
    hardStagnationLimit?: number;
    /** Fraction of any hard budget at which a single terse soft budget notice fires. Default 0.8. */
    softBudgetRatio?: number;
    /** Optional hard cap on assistant steps per session. */
    maxSteps?: number;
    /** Optional hard cap on tool calls per session. */
    maxToolCalls?: number;
    /** Optional hard cap on total tokens per session. */
    maxTotalTokens?: number;
    /** Optional hard cap on reasoning tokens per session. */
    maxReasoningTokens?: number;
    /** Optional pinned served model id; mismatch triggers drift alert/halt. */
    expectedModel?: string;
    /** Halt immediately when `expectedModel` drifts. Default true. */
    haltOnModelDrift?: boolean;
    /** Append ignorable `plugin:gih-brake/event` records to the session log. Default true. */
    persistPluginRecords?: boolean;
}
export declare const Config: z<Config>;
/**
 * Mount the non-identical stagnation detector, external BATS budget governor, and served_model drift guard.
 */
export declare function apply(ctx: Context, rawConfig?: Config): void;
declare const _default: {
    name: string;
    inject: string[];
    Config: z<Config>;
    apply: typeof apply;
};
export default _default;

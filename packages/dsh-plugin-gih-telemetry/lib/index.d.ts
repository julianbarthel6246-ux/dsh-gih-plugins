import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { z as zod } from 'zod';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { SessionTelemetryAccumulator, emptyTelemetryMetrics, extractSkillName, type AdditionalContextRef, type GihTelemetryMetrics, type SessionTokenTotals } from './metrics.js';
export { SessionTelemetryAccumulator, emptyTelemetryMetrics, extractSkillName, type AdditionalContextRef, type GihTelemetryMetrics, type SessionTokenTotals, };
declare module '@deepseek-ai/dsh-session' {
    interface PluginRecordMap {
        'plugin:gih-telemetry/metrics': GihTelemetryMetrics;
    }
}
/** Cordis plugin name. */
export declare const name = "gih-telemetry";
/** Required Cordis services (sessionProjections and agents are resolved optionally via ctx.get). */
export declare const inject: string[];
/** Plugin configuration. */
export interface Config {
    /** Master toggle for clean A/B ablation. Defaults to true. */
    enabled?: boolean;
    /** Persist uninstall-safe `plugin:gih-telemetry/metrics` records at each turn end. Defaults to true. */
    persistPluginRecords?: boolean;
    /** Optional local JSONL file path to append one metrics record per completed turn / session disposal. */
    exportPath?: string;
    /** Optional experiment arm label stamped into exported JSONL lines (e.g. "all-on", "all-off"). */
    armLabel?: string;
}
export declare const Config: z<Config>;
/** Zod schema for the `gihTelemetry` CQRS projection unit. */
export declare const gihTelemetryStateSchema: zod.ZodObject<{
    sessionId: zod.ZodString;
    totalTurns: zod.ZodNumber;
    totalToolCalls: zod.ZodNumber;
    toolSuccessCount: zod.ZodNumber;
    toolErrorCount: zod.ZodNumber;
    toolTimeoutCount: zod.ZodNumber;
    toolAbortedCount: zod.ZodNumber;
    verifiedSkillReads: zod.ZodArray<zod.ZodString>;
    skillReadCount: zod.ZodNumber;
    pluginInterventions: zod.ZodNumber;
    interventionTurns: zod.ZodNumber;
    servedModels: zod.ZodArray<zod.ZodString>;
    usage: zod.ZodObject<{
        inputTokens: zod.ZodNumber;
        outputTokens: zod.ZodNumber;
        cacheReadTokens: zod.ZodNumber;
        cacheWriteTokens: zod.ZodNumber;
        reasoningTokens: zod.ZodNumber;
        totalTokens: zod.ZodNumber;
    }, zod.core.$strip>;
    healthyZeroOverheadRatio: zod.ZodNumber;
}, zod.core.$strip>;
/**
 * Pure synchronous CQRS projection fold over committed `plugin:gih-telemetry/metrics` records.
 * Returns the exact same state reference on unrelated events for zero overhead (`Object.is`).
 */
export declare function foldGihTelemetryEvent(state: GihTelemetryMetrics, event: SessionEvent): GihTelemetryMetrics;
/**
 * Mount the 100% passive, zero-model-token A/B ablation telemetry recorder.
 */
export declare function apply(ctx: Context, rawConfig?: Config): void;
declare const _default: {
    name: string;
    inject: string[];
    Config: z<Config>;
    apply: typeof apply;
};
export default _default;

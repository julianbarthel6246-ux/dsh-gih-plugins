/**
 * @module dsh-plugin-gih-perception
 * Independent DeepSeek Harness plugin providing:
 * 1. Model-controlled workspace watches (`gih_watch` / `gih_unwatch`) with strictly 0 idle tokens
 *    and content-free structural deltas on `agent/pre-step` (never inlines file body text).
 * 2. Optional cross-tool untrusted-source provenance boundary tagging on `tools/post-execute`.
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type ContextFormed } from '@deepseek-ai/dsh-llm';
import { AgentWatchRegistry, fingerprintFile, formatStructuralDeltas, globToRegExp, matchWorkspaceGlob, resolveContainedPath, type FileFingerprint, type MatchWorkspaceGlobOptions, type StructuralDelta, type WatchSubscription } from './watcher.js';
export { AgentWatchRegistry, fingerprintFile, formatStructuralDeltas, globToRegExp, matchWorkspaceGlob, resolveContainedPath, type FileFingerprint, type MatchWorkspaceGlobOptions, type StructuralDelta, type WatchSubscription, };
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'gih-watch': {
            kind: 'gih-watch';
        } & ContextFormed;
        'gih-provenance': {
            kind: 'gih-provenance';
        } & ContextFormed;
    }
}
declare module '@deepseek-ai/dsh-session' {
    interface PluginRecordMap {
        'plugin:gih-perception/delta': {
            count: number;
            changes: readonly {
                relPath: string;
                change: 'created' | 'changed' | 'deleted';
                sha?: string;
            }[];
        };
    }
}
/** Cordis plugin name. */
export declare const name = "gih-perception";
/** Required Cordis services (workspace root is read from agent.session.header.cwd with fallback). */
export declare const inject: string[];
export declare const DEFAULT_UNTRUSTED_TOOLS: readonly string[];
/** Plugin configuration. */
export interface Config {
    /** Master toggle for clean A/B ablation. Defaults to true. */
    enabled?: boolean;
    /** Maximum simultaneous active watches per agent. Defaults to 16. */
    maxWatchesPerAgent?: number;
    /** Maximum files matched per glob watch. Defaults to 64. */
    maxGlobMatches?: number;
    /** Optional fallback workspace root when session.header.cwd is unset. Defaults to process.cwd(). */
    fallbackWorkspaceRoot?: string;
    /** Attach a concise untrusted-source provenance boundary marker on external tool outputs. Defaults to true. */
    tagUntrustedTools?: boolean;
    /** Tool names or `*`-wildcards classified as untrusted external data sources. */
    untrustedTools?: string[];
    /** Append ignorable `plugin:gih-perception/delta` session records when deltas fire. Defaults to true. */
    persistPluginRecords?: boolean;
}
export declare const Config: z<Config>;
/**
 * Mount workspace structural watch tools (`gih_watch`, `gih_unwatch`), zero-idle-token
 * pre-step delta emission, and optional untrusted-source provenance boundary tagging.
 */
export declare function apply(ctx: Context, rawConfig?: Config): void;
declare const _default: {
    name: string;
    inject: string[];
    Config: z<Config>;
    apply: typeof apply;
};
export default _default;

/** Structural snapshot of one watched file (strictly content-free). */
export interface FileFingerprint {
    readonly relPath: string;
    readonly exists: boolean;
    readonly sha256?: string;
    readonly bytes?: number;
    readonly lines?: number;
    readonly mtimeMs?: number;
}
/** One active watch subscription owned by an agent. */
export interface WatchSubscription {
    readonly watchId: string;
    readonly source: string;
    readonly kind: 'file' | 'glob';
    readonly workspaceRoot: string;
    readonly files: Map<string, FileFingerprint>;
}
/** One content-free structural change emitted when a watched target changes. */
export interface StructuralDelta {
    readonly watchId: string;
    readonly relPath: string;
    readonly change: 'created' | 'changed' | 'deleted';
    readonly prevSha?: string;
    readonly nextSha?: string;
    readonly prevLines?: number;
    readonly nextLines?: number;
    readonly lineDelta?: number;
}
/**
 * Strictly resolve `source` inside `workspaceRoot`, rejecting path traversal (`..`),
 * drive-escape paths, and symlink/junction escapes (including non-existent targets
 * beneath symlinked/junctioned ancestor directories and dangling symlinks).
 */
export declare function resolveContainedPath(workspaceRoot: string, source: string): {
    absPath: string;
    relPath: string;
};
/** Compute a content-free structural fingerprint (short SHA-256 + byte & line count). */
export declare function fingerprintFile(absPath: string, relPath: string, maxBytes?: number): FileFingerprint;
/** Convert a simple workspace glob pattern (`*`, `**`, `?`) into a bounded, ReDoS-safe RegExp. */
export declare function globToRegExp(pattern: string): RegExp;
/** Optional bounds for synchronous workspace glob traversal. */
export interface MatchWorkspaceGlobOptions {
    readonly maxVisitedEntries?: number;
    readonly maxDepth?: number;
}
/** Bounded workspace glob matcher (skips build/vcs dirs, rejects traversal, caps depth & visited entries). */
export declare function matchWorkspaceGlob(workspaceRoot: string, pattern: string, maxMatches?: number, options?: MatchWorkspaceGlobOptions): Array<{
    absPath: string;
    relPath: string;
}>;
/** Format one or more structural deltas into a terse, strictly content-free notification line. */
export declare function formatStructuralDeltas(deltas: readonly StructuralDelta[]): string;
/** Per-agent registry of active file/glob structural watches. */
export declare class AgentWatchRegistry {
    private readonly watches;
    private readonly maxWatches;
    private readonly maxGlobMatches;
    private counter;
    constructor(maxWatches?: number, maxGlobMatches?: number);
    /** Number of active watches for this agent. */
    get size(): number;
    /** Canonicalize a source path or glob pattern for consistent subscribe/unsubscribe matching. */
    private static canonicalizeSource;
    private static countExisting;
    /** Subscribe to (or update) a workspace-contained file or glob watch. */
    subscribe(workspaceRoot: string, source: string, kind?: 'file' | 'glob'): {
        watchId: string;
        kind: 'file' | 'glob';
        matchedCount: number;
        source: string;
    };
    /** Remove one watch by id, by source path/pattern, or clear all watches. */
    unsubscribe(query: {
        watchId?: string;
        source?: string;
        all?: boolean;
    }): string[];
    /**
     * Poll all active watches and return ONLY content-free structural deltas.
     * Returns an empty array when nothing changed (ensuring 0 idle tokens!).
     */
    pollChanges(): StructuralDelta[];
    /** Dispose all watches cleanly. */
    clear(): void;
}

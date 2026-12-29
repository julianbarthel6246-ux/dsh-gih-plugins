/** Tri-state classification of a tracked side-effect tool call. */
export type SideEffectState = 'CONFIRMED_APPLIED' | 'CONFIRMED_NOT_APPLIED' | 'UNKNOWN_OR_PARTIAL';
/** One tracked side-effect entry keyed by canonical call signature or explicit idempotency key. */
export interface SideEffectRecord {
    readonly key: string;
    readonly toolName: string;
    readonly state: SideEffectState;
    readonly callId: string;
    readonly updatedAt: number;
    /** Monotonic causal sequence at which this lock was recorded (prevents same-batch parallel reads from clearing it). */
    readonly createdSeq: number;
    readonly reason?: string;
}
/** Configuration governing classification and lock expiration. */
export interface SideEffectTrackerOptions {
    readonly guardedTools: readonly string[];
    readonly readonlyTools: readonly string[];
    readonly reconcileTools: readonly string[];
    readonly blockAppliedDuplicates: boolean;
    readonly lockTtlMs: number;
    readonly treatUnknownErrorsAsAmbiguous: boolean;
}
export declare const DEFAULT_GUARDED_TOOLS: readonly string[];
export declare const DEFAULT_READONLY_TOOLS: readonly string[];
export declare const DEFAULT_RECONCILE_TOOLS: readonly string[];
/** Convert a simple `*`-wildcard pattern into an anchored RegExp. */
export declare function wildcardToRegExp(pattern: string): RegExp;
/** Deterministic deep key-sorted JSON value for canonical argument hashing (cycle-safe & BigInt-safe). */
export declare function sortJsonValue(value: unknown, seen?: WeakSet<object>): unknown;
/** Extract an explicit caller-provided idempotency key from tool arguments when present. */
export declare function extractIdempotencyKey(args: unknown): string | undefined;
/** Extract a short stable fingerprint for `(toolName, canonicalArgs | idempotencyKey)`. */
export declare function computeCallLockKey(toolName: string, args: unknown): string;
/** Outcome metadata inspected during tri-state classification. */
export interface ToolOutcomeInfo {
    readonly isError: boolean;
    readonly errorCode?: string;
    readonly errorMessage?: string;
}
/** Classify a completed side-effecting tool outcome into the tri-state lattice. */
export declare function classifySideEffectOutcome(outcome: ToolOutcomeInfo, treatUnknownErrorsAsAmbiguous?: boolean): SideEffectState;
/** Per-agent tri-state side-effect tracker with TTL expiration and causal reconciliation clearing. */
export declare class SideEffectTracker {
    private readonly records;
    private readonly dispatchSeqByCallId;
    private readonly guardedMatchers;
    private readonly readonlyMatchers;
    private readonly reconcileMatchers;
    private readonly options;
    private seq;
    constructor(options: SideEffectTrackerOptions);
    /** Record causal dispatch order for a call so same-batch parallel reads cannot reconcile locks created later. */
    noteDispatch(callId: string): number;
    /** Whether a tool name is read-only / explicitly exempt from side-effect locking. */
    isReadonlyTool(toolName: string): boolean;
    /** Whether a successful call to this tool reconciles active UNKNOWN_OR_PARTIAL locks. */
    isReconcileTool(toolName: string): boolean;
    /** Whether a tool is subject to tri-state side-effect tracking and duplicate-retry guarding. */
    isGuardedTool(toolName: string): boolean;
    /** Evict expired lock records lazily using wall-clock timestamp `now`. */
    pruneExpired(now: number): void;
    /** Check whether an incoming call should be blocked fail-closed before dispatch. */
    checkBeforeDispatch(toolName: string, args: unknown, now?: number): {
        blocked: false;
    } | {
        blocked: true;
        record: SideEffectRecord;
        recoveryHint: string;
    };
    /** Observe a completed tool result, updating tri-state locks or clearing via causal reconciliation. */
    observeResult(toolName: string, args: unknown, callId: string, outcome: ToolOutcomeInfo, now?: number): {
        kind: 'none' | 'updated' | 'reconciled';
        record?: SideEffectRecord;
        clearedKeys?: readonly string[];
    };
    /** Snapshot current active lock records for diagnostics or testing. */
    snapshot(): readonly SideEffectRecord[];
    /** Clear all tracked state (used on disposal). */
    clear(): void;
}

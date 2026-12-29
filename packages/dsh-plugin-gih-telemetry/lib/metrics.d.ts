/** Token usage aggregate across a session. */
export interface SessionTokenTotals {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly reasoningTokens: number;
    readonly totalTokens: number;
}
/** Complete passive A/B telemetry snapshot for one session. */
export interface GihTelemetryMetrics {
    readonly sessionId: string;
    readonly totalTurns: number;
    readonly totalToolCalls: number;
    readonly toolSuccessCount: number;
    readonly toolErrorCount: number;
    readonly toolTimeoutCount: number;
    readonly toolAbortedCount: number;
    readonly verifiedSkillReads: readonly string[];
    readonly skillReadCount: number;
    readonly pluginInterventions: number;
    readonly interventionTurns: number;
    readonly servedModels: readonly string[];
    readonly usage: SessionTokenTotals;
    readonly healthyZeroOverheadRatio: number;
}
/** Create an empty initial telemetry state for a session. */
export declare function emptyTelemetryMetrics(sessionId: string): GihTelemetryMetrics;
/** Extract the requested skill name from a `skill` tool call's arguments. */
export declare function extractSkillName(args: unknown): string | undefined;
/** Context message descriptor passed from `tools/result` for ID-based intervention deduplication. */
export interface AdditionalContextRef {
    readonly id?: string;
    readonly sourceKind: string;
}
/** Mutable per-session accumulator backing the zero-token passive telemetry recorder. */
export declare class SessionTelemetryAccumulator {
    private readonly sessionId;
    private totalTurns;
    private totalToolCalls;
    private toolSuccessCount;
    private toolErrorCount;
    private toolTimeoutCount;
    private toolAbortedCount;
    private readonly verifiedSkillReads;
    private skillReadCount;
    private pluginInterventions;
    private currentTurnHadIntervention;
    private currentStepHadBrakeNotice;
    private interventionTurns;
    private readonly servedModels;
    private readonly countedMessageIds;
    private seededFromPrior;
    private inputTokens;
    private outputTokens;
    private cacheReadTokens;
    private cacheWriteTokens;
    private reasoningTokens;
    private totalTokens;
    constructor(sessionId: string);
    /**
     * Additively seed prior persisted cumulative counters when resuming an existing session.
     * Idempotent: calling more than once is a no-op.
     */
    seedPriorSnapshot(prior: GihTelemetryMetrics): void;
    /** Record start of a turn. */
    onTurnStart(): void;
    /** Record completion of a turn and return the updated snapshot. */
    onTurnEnd(): GihTelemetryMetrics;
    /** Observe an assistant message for served model identity and disjoint token usage. */
    onAssistantMessage(servedModel?: string, usage?: {
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
        reasoningTokens?: number;
        totalTokens?: number;
    }): void;
    /**
     * Observe a user-role message to detect injected `gih-*` plugin context notices.
     * Deduplicates by `messageId` so notices observed on both `tools/result` and `user/message`
     * are counted strictly once.
     */
    onUserMessageSourceKind(sourceKind: string, messageId?: string): void;
    /** Observe a finalized tool execution result. */
    onToolResult(toolName: string, args: unknown, isError: boolean, errorCode?: string, additionalContexts?: readonly (string | AdditionalContextRef)[]): void;
    /**
     * Record a hard-brake plugin event only when no `gih-compute-brake` message was
     * already counted for the current step (prevents double-counting tool-triggered hard stops).
     */
    onHardBrakeRecord(): void;
    /** Explicitly increment intervention counter (e.g. from a `plugin:gih-*` record). */
    recordIntervention(): void;
    /** Produce an immutable metrics snapshot. */
    snapshot(): GihTelemetryMetrics;
}

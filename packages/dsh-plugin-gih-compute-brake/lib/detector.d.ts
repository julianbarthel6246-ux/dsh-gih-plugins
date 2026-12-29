/** Configuration thresholds for stagnation, BATS budget, and served-model drift detection. */
export interface ComputeBrakeConfig {
    readonly maxConsecutiveFailures: number;
    readonly oscillationWindow: number;
    readonly maxSameFileEditsWithoutReadOrTest: number;
    readonly hardStagnationLimit: number;
    readonly softBudgetRatio: number;
    readonly maxSteps?: number;
    readonly maxToolCalls?: number;
    readonly maxTotalTokens?: number;
    readonly maxReasoningTokens?: number;
    readonly expectedModel?: string;
    readonly haltOnModelDrift: boolean;
}
/** Observed token usage slice from an assistant message. */
export interface ObservedUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
    readonly reasoningTokens?: number;
    readonly totalTokens?: number;
}
/** Soft factual notice or hard brake verdict emitted by the detector. */
export type BrakeSignal = {
    readonly kind: 'none';
} | {
    readonly kind: 'soft';
    readonly category: 'stagnation' | 'budget' | 'model-drift';
    readonly code: string;
    readonly message: string;
} | {
    readonly kind: 'hard';
    readonly category: 'stagnation' | 'budget' | 'model-drift';
    readonly code: string;
    readonly message: string;
};
/** Normalize an oscillation window length to an even integer >= 4. */
export declare function normalizeOscillationWindow(raw: number): number;
/** Normalize a file path argument from edit/write/apply_patch tools for churn tracking. */
export declare function extractEditedFilePath(toolName: string, args: unknown): string | undefined;
/**
 * Pure per-agent stagnation, BATS budget, and served-model drift tracker.
 * Emits zero notices on healthy turns; triggers soft factual lines or hard stops on real thresholds.
 */
export declare class ComputeBrakeTracker {
    private readonly cfg;
    private steps;
    private toolCalls;
    private totalTokens;
    private reasoningTokens;
    private consecutiveFailures;
    private stagnationHits;
    private recentToolEvents;
    private recentFailedTools;
    private lastEditedFile;
    private consecutiveSameFileEdits;
    private hardReason;
    private emittedSoftKeys;
    private observedModels;
    constructor(cfg: ComputeBrakeConfig);
    /** Whether a hard brake is currently latched for this agent. */
    get halted(): {
        category: 'stagnation' | 'budget' | 'model-drift';
        code: string;
        message: string;
    } | undefined;
    /** Current numeric counters for diagnostics and testing. */
    snapshot(): {
        steps: number;
        toolCalls: number;
        totalTokens: number;
        reasoningTokens: number;
        consecutiveFailures: number;
        consecutiveSameFileEdits: number;
        stagnationHits: number;
        observedModels: readonly string[];
        halted: boolean;
    };
    /**
     * Reset streak counters and stagnation hard-stop when the human submits fresh user input.
     * Hard session budgets and model-drift halts remain latched.
     */
    resetStreaksOnUserTurn(): void;
    /** Record one assistant step's model identity and token usage. */
    observeAssistantStep(servedModel?: string, usage?: ObservedUsage): BrakeSignal;
    private accumulateUsage;
    /** Record one tool execution result and evaluate stagnation + tool-call budgets. */
    observeToolResult(toolName: string, args: unknown, isError: boolean): BrakeSignal;
    private evaluateBudgets;
    private evaluateStagnation;
    /**
     * Detect STAGNANT A<->B alternation only:
     * - Tool names must alternate A, B, A, B, ... with A !== B; AND
     * - Either at least one call in the window failed (isError), OR both alternating slots
     *   revisit repeated targets/signatures (never fires on distinct-target passing edit<->bash or grep<->read).
     */
    private isOscillating;
    private emitSoftOnce;
}

/** Create an empty initial telemetry state for a session. */
export function emptyTelemetryMetrics(sessionId) {
    return {
        sessionId,
        totalTurns: 0,
        totalToolCalls: 0,
        toolSuccessCount: 0,
        toolErrorCount: 0,
        toolTimeoutCount: 0,
        toolAbortedCount: 0,
        verifiedSkillReads: [],
        skillReadCount: 0,
        pluginInterventions: 0,
        interventionTurns: 0,
        servedModels: [],
        usage: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            totalTokens: 0,
        },
        healthyZeroOverheadRatio: 1,
    };
}
function computeZeroOverheadRatio(totalTurns, interventionTurns) {
    if (totalTurns <= 0)
        return 1;
    const healthy = Math.max(0, totalTurns - interventionTurns);
    return Number((healthy / totalTurns).toFixed(4));
}
/** Extract the requested skill name from a `skill` tool call's arguments. */
export function extractSkillName(args) {
    if (args === null || typeof args !== 'object' || Array.isArray(args))
        return undefined;
    const rec = args;
    for (const k of ['name', 'skill', 'skillName']) {
        const val = rec[k];
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    return undefined;
}
const GIH_INTERVENTION_SOURCE_PREFIX = 'gih-';
const GIH_GUARD_ERROR_CODES = new Set(['SIDE_EFFECT_RETRY_BLOCKED']);
/** Mutable per-session accumulator backing the zero-token passive telemetry recorder. */
export class SessionTelemetryAccumulator {
    sessionId;
    totalTurns = 0;
    totalToolCalls = 0;
    toolSuccessCount = 0;
    toolErrorCount = 0;
    toolTimeoutCount = 0;
    toolAbortedCount = 0;
    verifiedSkillReads = new Set();
    skillReadCount = 0;
    pluginInterventions = 0;
    currentTurnHadIntervention = false;
    currentStepHadBrakeNotice = false;
    interventionTurns = 0;
    servedModels = new Set();
    countedMessageIds = new Set();
    seededFromPrior = false;
    inputTokens = 0;
    outputTokens = 0;
    cacheReadTokens = 0;
    cacheWriteTokens = 0;
    reasoningTokens = 0;
    totalTokens = 0;
    constructor(sessionId) {
        this.sessionId = sessionId;
    }
    /**
     * Additively seed prior persisted cumulative counters when resuming an existing session.
     * Idempotent: calling more than once is a no-op.
     */
    seedPriorSnapshot(prior) {
        if (this.seededFromPrior)
            return;
        this.seededFromPrior = true;
        this.totalTurns += Math.max(0, prior.totalTurns);
        this.totalToolCalls += Math.max(0, prior.totalToolCalls);
        this.toolSuccessCount += Math.max(0, prior.toolSuccessCount);
        this.toolErrorCount += Math.max(0, prior.toolErrorCount);
        this.toolTimeoutCount += Math.max(0, prior.toolTimeoutCount);
        this.toolAbortedCount += Math.max(0, prior.toolAbortedCount);
        for (const skill of prior.verifiedSkillReads)
            this.verifiedSkillReads.add(skill);
        this.skillReadCount += Math.max(0, prior.skillReadCount);
        this.pluginInterventions += Math.max(0, prior.pluginInterventions);
        this.interventionTurns += Math.max(0, prior.interventionTurns);
        for (const model of prior.servedModels)
            this.servedModels.add(model);
        this.inputTokens += Math.max(0, prior.usage.inputTokens);
        this.outputTokens += Math.max(0, prior.usage.outputTokens);
        this.cacheReadTokens += Math.max(0, prior.usage.cacheReadTokens);
        this.cacheWriteTokens += Math.max(0, prior.usage.cacheWriteTokens);
        this.reasoningTokens += Math.max(0, prior.usage.reasoningTokens);
        this.totalTokens += Math.max(0, prior.usage.totalTokens);
    }
    /** Record start of a turn. */
    onTurnStart() {
        this.currentTurnHadIntervention = false;
        this.currentStepHadBrakeNotice = false;
    }
    /** Record completion of a turn and return the updated snapshot. */
    onTurnEnd() {
        this.totalTurns += 1;
        if (this.currentTurnHadIntervention) {
            this.interventionTurns += 1;
            this.currentTurnHadIntervention = false;
        }
        this.currentStepHadBrakeNotice = false;
        return this.snapshot();
    }
    /** Observe an assistant message for served model identity and disjoint token usage. */
    onAssistantMessage(servedModel, usage) {
        this.currentStepHadBrakeNotice = false;
        if (servedModel)
            this.servedModels.add(servedModel);
        if (usage) {
            const inp = Math.max(0, usage.inputTokens);
            const out = Math.max(0, usage.outputTokens);
            const cr = Math.max(0, usage.cacheReadTokens ?? 0);
            const cw = Math.max(0, usage.cacheWriteTokens ?? 0);
            const reas = Math.max(0, usage.reasoningTokens ?? 0);
            const tot = usage.totalTokens !== undefined ? Math.max(0, usage.totalTokens) : inp + out + cr + cw;
            this.inputTokens += inp;
            this.outputTokens += out;
            this.cacheReadTokens += cr;
            this.cacheWriteTokens += cw;
            this.reasoningTokens += reas;
            this.totalTokens += tot;
        }
    }
    /**
     * Observe a user-role message to detect injected `gih-*` plugin context notices.
     * Deduplicates by `messageId` so notices observed on both `tools/result` and `user/message`
     * are counted strictly once.
     */
    onUserMessageSourceKind(sourceKind, messageId) {
        if (!sourceKind.startsWith(GIH_INTERVENTION_SOURCE_PREFIX))
            return;
        if (messageId) {
            if (this.countedMessageIds.has(messageId))
                return;
            this.countedMessageIds.add(messageId);
        }
        if (sourceKind === 'gih-compute-brake') {
            this.currentStepHadBrakeNotice = true;
        }
        this.recordIntervention();
    }
    /** Observe a finalized tool execution result. */
    onToolResult(toolName, args, isError, errorCode, additionalContexts) {
        this.totalToolCalls += 1;
        if (!isError) {
            this.toolSuccessCount += 1;
            if (toolName === 'skill') {
                this.skillReadCount += 1;
                const skillName = extractSkillName(args);
                if (skillName)
                    this.verifiedSkillReads.add(skillName);
            }
        }
        else {
            this.toolErrorCount += 1;
            const code = errorCode?.toUpperCase() ?? '';
            if (code === 'TOOL_TIMEOUT')
                this.toolTimeoutCount += 1;
            if (code === 'ABORTED' || code === 'ABORTED_BEFORE_DISPATCH')
                this.toolAbortedCount += 1;
            if (GIH_GUARD_ERROR_CODES.has(code)) {
                this.recordIntervention();
            }
        }
        if (additionalContexts) {
            for (const item of additionalContexts) {
                if (typeof item === 'string') {
                    this.onUserMessageSourceKind(item);
                }
                else {
                    this.onUserMessageSourceKind(item.sourceKind, item.id);
                }
            }
        }
    }
    /**
     * Record a hard-brake plugin event only when no `gih-compute-brake` message was
     * already counted for the current step (prevents double-counting tool-triggered hard stops).
     */
    onHardBrakeRecord() {
        if (this.currentStepHadBrakeNotice)
            return;
        this.currentStepHadBrakeNotice = true;
        this.recordIntervention();
    }
    /** Explicitly increment intervention counter (e.g. from a `plugin:gih-*` record). */
    recordIntervention() {
        this.pluginInterventions += 1;
        this.currentTurnHadIntervention = true;
    }
    /** Produce an immutable metrics snapshot. */
    snapshot() {
        return {
            sessionId: this.sessionId,
            totalTurns: this.totalTurns,
            totalToolCalls: this.totalToolCalls,
            toolSuccessCount: this.toolSuccessCount,
            toolErrorCount: this.toolErrorCount,
            toolTimeoutCount: this.toolTimeoutCount,
            toolAbortedCount: this.toolAbortedCount,
            verifiedSkillReads: [...this.verifiedSkillReads].sort(),
            skillReadCount: this.skillReadCount,
            pluginInterventions: this.pluginInterventions,
            interventionTurns: this.interventionTurns,
            servedModels: [...this.servedModels].sort(),
            usage: {
                inputTokens: this.inputTokens,
                outputTokens: this.outputTokens,
                cacheReadTokens: this.cacheReadTokens,
                cacheWriteTokens: this.cacheWriteTokens,
                reasoningTokens: this.reasoningTokens,
                totalTokens: this.totalTokens,
            },
            healthyZeroOverheadRatio: computeZeroOverheadRatio(this.totalTurns, this.interventionTurns),
        };
    }
}

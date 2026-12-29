import { createHash } from 'node:crypto';
const EDIT_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch']);
const VERIFY_TOOLS = new Set(['read', 'glob', 'grep', 'bash', 'pwsh']);
const APPLY_PATCH_FILE_RE = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/m;
/** Normalize an oscillation window length to an even integer >= 4. */
export function normalizeOscillationWindow(raw) {
    const floored = Math.floor(raw);
    if (!Number.isFinite(floored) || floored < 4)
        return 4;
    return floored % 2 === 0 ? floored : floored + 1;
}
/** Safe canonical JSON fingerprint with cycle & BigInt protection (preserves shared non-circular DAG refs). */
function stableArgSignature(toolName, args) {
    const edited = extractEditedFilePath(toolName, args);
    if (edited !== undefined)
        return `file:${edited}`;
    const seen = new WeakSet();
    function normalize(value) {
        if (typeof value === 'bigint')
            return `bigint:${value.toString()}`;
        if (value === null || typeof value !== 'object')
            return value;
        if (seen.has(value))
            return '[Circular]';
        seen.add(value);
        try {
            if (Array.isArray(value))
                return value.map(normalize);
            const rec = value;
            const out = {};
            for (const k of Object.keys(rec).sort()) {
                out[k] = normalize(rec[k]);
            }
            return out;
        }
        finally {
            seen.delete(value);
        }
    }
    const serialized = JSON.stringify(normalize(args ?? null)) ?? 'null';
    return createHash('sha256').update(`${toolName}:${serialized}`).digest('hex').slice(0, 12);
}
/** Normalize a file path argument from edit/write/apply_patch tools for churn tracking. */
export function extractEditedFilePath(toolName, args) {
    const lower = toolName.toLowerCase();
    if (!EDIT_TOOLS.has(lower))
        return undefined;
    if (typeof args === 'string' && lower === 'apply_patch') {
        const match = APPLY_PATCH_FILE_RE.exec(args);
        return match?.[1] ? match[1].trim().replace(/\\/g, '/') : undefined;
    }
    if (args === null || typeof args !== 'object' || Array.isArray(args))
        return undefined;
    const rec = args;
    for (const key of ['path', 'file_path', 'filePath', 'target_file', 'filename']) {
        const value = rec[key];
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim().replace(/\\/g, '/');
        }
    }
    if (lower === 'apply_patch') {
        for (const key of ['patch', 'input', 'diff', 'text']) {
            const value = rec[key];
            if (typeof value === 'string') {
                const match = APPLY_PATCH_FILE_RE.exec(value);
                if (match?.[1])
                    return match[1].trim().replace(/\\/g, '/');
            }
        }
    }
    return undefined;
}
/**
 * Pure per-agent stagnation, BATS budget, and served-model drift tracker.
 * Emits zero notices on healthy turns; triggers soft factual lines or hard stops on real thresholds.
 */
export class ComputeBrakeTracker {
    cfg;
    steps = 0;
    toolCalls = 0;
    totalTokens = 0;
    reasoningTokens = 0;
    consecutiveFailures = 0;
    stagnationHits = 0;
    recentToolEvents = [];
    recentFailedTools = [];
    lastEditedFile;
    consecutiveSameFileEdits = 0;
    hardReason;
    emittedSoftKeys = new Set();
    observedModels = new Set();
    constructor(cfg) {
        this.cfg = {
            ...cfg,
            oscillationWindow: normalizeOscillationWindow(cfg.oscillationWindow),
        };
    }
    /** Whether a hard brake is currently latched for this agent. */
    get halted() {
        return this.hardReason;
    }
    /** Current numeric counters for diagnostics and testing. */
    snapshot() {
        return {
            steps: this.steps,
            toolCalls: this.toolCalls,
            totalTokens: this.totalTokens,
            reasoningTokens: this.reasoningTokens,
            consecutiveFailures: this.consecutiveFailures,
            consecutiveSameFileEdits: this.consecutiveSameFileEdits,
            stagnationHits: this.stagnationHits,
            observedModels: [...this.observedModels],
            halted: this.hardReason !== undefined,
        };
    }
    /**
     * Reset streak counters and stagnation hard-stop when the human submits fresh user input.
     * Hard session budgets and model-drift halts remain latched.
     */
    resetStreaksOnUserTurn() {
        this.consecutiveFailures = 0;
        this.stagnationHits = 0;
        this.recentToolEvents = [];
        this.recentFailedTools = [];
        this.lastEditedFile = undefined;
        this.consecutiveSameFileEdits = 0;
        if (this.hardReason?.category === 'stagnation') {
            this.hardReason = undefined;
        }
    }
    /** Record one assistant step's model identity and token usage. */
    observeAssistantStep(servedModel, usage) {
        this.steps += 1;
        let softDriftSignal = { kind: 'none' };
        if (servedModel) {
            this.observedModels.add(servedModel);
            if (this.cfg.expectedModel && servedModel !== this.cfg.expectedModel) {
                const message = `[gih-compute-brake] model_drift: expected "${this.cfg.expectedModel}" but served "${servedModel}".`;
                if (this.cfg.haltOnModelDrift) {
                    this.hardReason = { category: 'model-drift', code: 'SERVED_MODEL_DRIFT', message };
                    // Still record usage before returning hard halt
                    this.accumulateUsage(usage);
                    return { kind: 'hard', ...this.hardReason };
                }
                softDriftSignal = this.emitSoftOnce(`drift:${servedModel}`, 'model-drift', 'SERVED_MODEL_DRIFT', message);
            }
        }
        // ALWAYS accumulate token usage and evaluate budgets even when soft drift occurred
        this.accumulateUsage(usage);
        const budgetSignal = this.evaluateBudgets();
        if (budgetSignal.kind === 'hard')
            return budgetSignal;
        if (softDriftSignal.kind !== 'none')
            return softDriftSignal;
        return budgetSignal;
    }
    accumulateUsage(usage) {
        if (!usage)
            return;
        const stepTotal = usage.totalTokens ??
            usage.inputTokens +
                usage.outputTokens +
                (usage.cacheReadTokens ?? 0) +
                (usage.cacheWriteTokens ?? 0);
        if (Number.isFinite(stepTotal)) {
            this.totalTokens += Math.max(0, stepTotal);
        }
        const reas = usage.reasoningTokens ?? 0;
        if (Number.isFinite(reas)) {
            this.reasoningTokens += Math.max(0, reas);
        }
    }
    /** Record one tool execution result and evaluate stagnation + tool-call budgets. */
    observeToolResult(toolName, args, isError) {
        this.toolCalls += 1;
        // Track normalized (name, signature, isError) tuples for stagnant oscillation detection
        this.recentToolEvents.push({
            name: toolName,
            signature: stableArgSignature(toolName, args),
            isError,
        });
        const maxWin = Math.max(4, this.cfg.oscillationWindow);
        if (this.recentToolEvents.length > maxWin) {
            this.recentToolEvents.shift();
        }
        // Track consecutive non-identical failures
        if (isError) {
            this.consecutiveFailures += 1;
            this.recentFailedTools.push(toolName);
            if (this.recentFailedTools.length > 8)
                this.recentFailedTools.shift();
        }
        else {
            this.consecutiveFailures = 0;
            this.recentFailedTools = [];
        }
        // Track same-file edit churn without intervening read/test pass
        const editedPath = extractEditedFilePath(toolName, args);
        if (editedPath !== undefined) {
            if (this.lastEditedFile === editedPath) {
                this.consecutiveSameFileEdits += 1;
            }
            else {
                this.lastEditedFile = editedPath;
                this.consecutiveSameFileEdits = 1;
            }
        }
        else if (!isError && VERIFY_TOOLS.has(toolName.toLowerCase())) {
            this.lastEditedFile = undefined;
            this.consecutiveSameFileEdits = 0;
        }
        // Check budgets first (hard limits take precedence)
        const budgetSignal = this.evaluateBudgets();
        if (budgetSignal.kind === 'hard')
            return budgetSignal;
        // Check stagnation patterns
        const stagnation = this.evaluateStagnation();
        if (stagnation.kind !== 'none')
            return stagnation;
        return budgetSignal;
    }
    evaluateBudgets() {
        const hardChecks = [
            [this.steps, this.cfg.maxSteps, 'steps'],
            [this.toolCalls, this.cfg.maxToolCalls, 'tool_calls'],
            [this.totalTokens, this.cfg.maxTotalTokens, 'total_tokens'],
            [this.reasoningTokens, this.cfg.maxReasoningTokens, 'reasoning_tokens'],
        ];
        for (const [used, cap, label] of hardChecks) {
            if (cap !== undefined && cap > 0 && used >= cap) {
                const message = `[gih-compute-brake] budget_hard_stop: ${label} ${used}/${cap}.`;
                this.hardReason = { category: 'budget', code: `BUDGET_HARD_${label.toUpperCase()}`, message };
                return { kind: 'hard', ...this.hardReason };
            }
        }
        const softParts = [];
        const ratio = this.cfg.softBudgetRatio;
        for (const [used, cap, label] of hardChecks) {
            if (cap !== undefined && cap > 0 && used >= Math.ceil(cap * ratio)) {
                softParts.push(`${label} ${used}/${cap}`);
            }
        }
        if (softParts.length > 0) {
            const key = `budget-soft:${softParts.map((p) => p.split(' ')[0]).join(',')}`;
            return this.emitSoftOnce(key, 'budget', 'BUDGET_SOFT_THRESHOLD', `[gih-compute-brake] budget: ${softParts.join(', ')}.`);
        }
        return { kind: 'none' };
    }
    evaluateStagnation() {
        const reasons = [];
        if (this.cfg.maxConsecutiveFailures > 0 && this.consecutiveFailures >= this.cfg.maxConsecutiveFailures) {
            const tools = [...new Set(this.recentFailedTools)].join('/');
            reasons.push({
                code: 'CONSECUTIVE_FAILURES',
                desc: `${this.consecutiveFailures} consecutive failures across ${tools}`,
            });
        }
        if (this.isOscillating()) {
            const a = this.recentToolEvents[this.recentToolEvents.length - 2]?.name ?? '?';
            const b = this.recentToolEvents[this.recentToolEvents.length - 1]?.name ?? '?';
            reasons.push({
                code: 'TOOL_OSCILLATION',
                desc: `stagnant alternating loop ${a}<->${b} over last ${this.cfg.oscillationWindow} calls`,
            });
        }
        if (this.cfg.maxSameFileEditsWithoutReadOrTest > 0 &&
            this.consecutiveSameFileEdits >= this.cfg.maxSameFileEditsWithoutReadOrTest &&
            this.lastEditedFile) {
            reasons.push({
                code: 'SAME_FILE_EDIT_CHURN',
                desc: `${this.consecutiveSameFileEdits} edits to "${this.lastEditedFile}" without passing read/test verification`,
            });
        }
        if (reasons.length === 0)
            return { kind: 'none' };
        this.stagnationHits += 1;
        const primary = reasons[0];
        const summary = reasons.map((r) => r.desc).join('; ');
        if (this.cfg.hardStagnationLimit > 0 && this.stagnationHits >= this.cfg.hardStagnationLimit) {
            const message = `[gih-compute-brake] stagnation_hard_stop: ${summary}.`;
            this.hardReason = { category: 'stagnation', code: `HARD_${primary.code}`, message };
            return { kind: 'hard', ...this.hardReason };
        }
        const message = `[gih-compute-brake] stagnation: ${summary}.`;
        return { kind: 'soft', category: 'stagnation', code: primary.code, message };
    }
    /**
     * Detect STAGNANT A<->B alternation only:
     * - Tool names must alternate A, B, A, B, ... with A !== B; AND
     * - Either at least one call in the window failed (isError), OR both alternating slots
     *   revisit repeated targets/signatures (never fires on distinct-target passing edit<->bash or grep<->read).
     */
    isOscillating() {
        const win = this.cfg.oscillationWindow;
        if (win < 4 || win % 2 !== 0)
            return false;
        if (this.recentToolEvents.length < win)
            return false;
        const slice = this.recentToolEvents.slice(-win);
        const first = slice[0];
        const second = slice[1];
        if (!first || !second || first.name === second.name)
            return false;
        const aSigs = new Set();
        const bSigs = new Set();
        let hasError = false;
        const half = win / 2;
        for (let i = 0; i < slice.length; i++) {
            const item = slice[i];
            const expectedName = i % 2 === 0 ? first.name : second.name;
            if (item.name !== expectedName)
                return false;
            if (item.isError)
                hasError = true;
            if (i % 2 === 0)
                aSigs.add(item.signature);
            else
                bSigs.add(item.signature);
        }
        if (hasError)
            return true;
        // Healthy passing alternation across distinct targets (e.g. edit(f1)->bash(t1)->edit(f2)->bash(t2)) is NOT stagnant!
        return aSigs.size < half && bSigs.size < half;
    }
    emitSoftOnce(key, category, code, message) {
        if (this.emittedSoftKeys.has(key))
            return { kind: 'none' };
        this.emittedSoftKeys.add(key);
        return { kind: 'soft', category, code, message };
    }
}

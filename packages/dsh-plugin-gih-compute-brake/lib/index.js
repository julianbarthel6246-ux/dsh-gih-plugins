import z from '@deepseek-ai/schemastery';
import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm';
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store';
import { ComputeBrakeTracker, extractEditedFilePath, normalizeOscillationWindow, } from './detector.js';
export { ComputeBrakeTracker, extractEditedFilePath, normalizeOscillationWindow, };
/** Cordis plugin name. */
export const name = 'gih-compute-brake';
/** Required Cordis services. */
export const inject = ['tools', 'agents'];
export const Config = z.object({
    enabled: z.boolean().default(true),
    maxConsecutiveFailures: z.number().min(0).default(4),
    oscillationWindow: z.number().step(2).min(4).default(6),
    maxSameFileEditsWithoutReadOrTest: z.number().min(0).default(4),
    hardStagnationLimit: z.number().min(0).default(3),
    softBudgetRatio: z.number().min(0.1).max(0.99).default(0.8),
    maxSteps: z.number().min(1),
    maxToolCalls: z.number().min(1),
    maxTotalTokens: z.number().min(1),
    maxReasoningTokens: z.number().min(1),
    expectedModel: z.string(),
    haltOnModelDrift: z.boolean().default(true),
    persistPluginRecords: z.boolean().default(true),
});
function buildNotice(signal) {
    return createUserMessage({
        content: [{ type: 'text', text: signal.message }],
        source: {
            kind: 'gih-compute-brake',
            form: 'notice',
            summary: boundContextSummary(signal.message),
        },
    });
}
function tryPersist(agent, persistEnabled, tracker, signal, defer = false) {
    if (!persistEnabled || !agent?.session)
        return;
    const session = agent.session;
    const snap = tracker.snapshot();
    const payload = {
        severity: signal.kind,
        category: signal.category,
        code: signal.code,
        message: signal.message,
        steps: snap.steps,
        toolCalls: snap.toolCalls,
        totalTokens: snap.totalTokens,
        reasoningTokens: snap.reasoningTokens,
    };
    const write = () => {
        try {
            appendPluginRecord(session, 'plugin:gih-brake/event', payload);
        }
        catch {
            // Session may be unentered or read-only; never interrupt execution.
        }
    };
    if (defer)
        queueMicrotask(write);
    else
        write();
}
/**
 * Mount the non-identical stagnation detector, external BATS budget governor, and served_model drift guard.
 */
export function apply(ctx, rawConfig = {}) {
    if (rawConfig.enabled === false)
        return;
    const detectorConfig = {
        maxConsecutiveFailures: rawConfig.maxConsecutiveFailures ?? 4,
        oscillationWindow: normalizeOscillationWindow(rawConfig.oscillationWindow ?? 6),
        maxSameFileEditsWithoutReadOrTest: rawConfig.maxSameFileEditsWithoutReadOrTest ?? 4,
        hardStagnationLimit: rawConfig.hardStagnationLimit ?? 3,
        softBudgetRatio: rawConfig.softBudgetRatio ?? 0.8,
        maxSteps: rawConfig.maxSteps,
        maxToolCalls: rawConfig.maxToolCalls,
        maxTotalTokens: rawConfig.maxTotalTokens,
        maxReasoningTokens: rawConfig.maxReasoningTokens,
        expectedModel: rawConfig.expectedModel,
        haltOnModelDrift: rawConfig.haltOnModelDrift ?? true,
    };
    const persistPluginRecords = rawConfig.persistPluginRecords ?? true;
    const trackers = new WeakMap();
    const pendingStepNotices = new WeakMap();
    function trackerFor(agent) {
        let tracker = trackers.get(agent);
        if (!tracker) {
            tracker = new ComputeBrakeTracker(detectorConfig);
            trackers.set(agent, tracker);
        }
        return tracker;
    }
    function queueNotice(agent, msg) {
        const list = pendingStepNotices.get(agent) ?? [];
        list.push(msg);
        pendingStepNotices.set(agent, list);
    }
    ctx.effect(function* () {
        // 1. Observe durable assistant/message events for steps, token usage, and served_model drift
        yield ctx.on('session/event', (session, event) => {
            try {
                if (event.type !== 'assistant/message')
                    return;
                const agent = ctx.agents.get(session.id);
                if (!agent)
                    return;
                const tracker = trackerFor(agent);
                const servedModel = event.data.message.source.model;
                const signal = tracker.observeAssistantStep(servedModel, event.data.usage);
                if (signal.kind === 'none')
                    return;
                // Defer outside session/event publication boundary to avoid reentrant Session.append rejection
                tryPersist(agent, persistPluginRecords, tracker, signal, true);
                if (signal.kind === 'soft') {
                    queueNotice(agent, buildNotice(signal));
                }
                else if (signal.kind === 'hard') {
                    ctx.logger.warn(signal.message);
                    // Abort immediately without touching inbox synchronously inside session/event publication,
                    // then clear pending inbox safely on the next microtask.
                    agent.cancel({ kind: 'hook', reason: signal.message }, { keepInbox: true });
                    queueMicrotask(() => {
                        try {
                            agent.cancel({ kind: 'hook', reason: signal.message }, { keepInbox: false });
                            agent.inbox?.clear();
                        }
                        catch {
                            // Agent or session may already be disposed.
                        }
                    });
                }
            }
            catch (error) {
                ctx.logger.warn('gih-compute-brake: session/event observer error: %o', error);
            }
        });
        // 2. Observe top-level model-direct tool results in tools/post-execute (ALWAYS delegates via next())
        yield ctx.on('tools/post-execute', async (exec, result, next) => {
            const downstream = await next();
            if (!exec.agent || exec.parent !== undefined)
                return downstream;
            const tracker = trackerFor(exec.agent);
            const signal = tracker.observeToolResult(exec.name, exec.arguments, result.isError);
            if (signal.kind === 'none')
                return downstream;
            tryPersist(exec.agent, persistPluginRecords, tracker, signal);
            if (signal.kind === 'hard') {
                ctx.logger.warn(signal.message);
                exec.agent.cancel({ kind: 'hook', reason: signal.message }, { keepInbox: false });
            }
            const notice = buildNotice(signal);
            return {
                ...downstream,
                additionalContexts: [notice, ...(downstream.additionalContexts ?? [])],
            };
        });
        // 3. Enforce hard brake deterministically at agent/pre-step and deliver any pending step-level soft notices
        yield ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
            const tracker = trackerFor(agent);
            if (messages.some((m) => m.source.kind === 'user')) {
                tracker.resetStreaksOnUserTurn();
            }
            if (tracker.halted) {
                ctx.logger.warn(`gih-compute-brake: rejecting pre-step (${tracker.halted.code})`);
                return { kind: 'reject' };
            }
            const decision = await next();
            if (decision.kind === 'reject')
                return decision;
            const queued = pendingStepNotices.get(agent);
            if (!queued || queued.length === 0)
                return decision;
            pendingStepNotices.delete(agent);
            return {
                ...decision,
                messages: [...decision.messages, ...queued],
            };
        });
        // 4. Clean up per-agent state on disposal
        yield ctx.on('agent/disposed', ({ agent }) => {
            try {
                trackers.delete(agent);
                pendingStepNotices.delete(agent);
            }
            catch {
                // Ignore cleanup errors.
            }
        });
    }, 'gih-compute-brake lifecycle');
}
export default { name, inject, Config, apply };

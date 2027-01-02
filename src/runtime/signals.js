/**
 * Mid-Task Dynamic Runtime Signals (GIH-DSH v3.4, W4).
 *
 * Rendered via DSH `ctx.systemPrompt.context({ name: 'gih:runtime', order: 128,
 * interpolate: false, required: false, text })`:
 * - Pure, idempotent render per turn (calling render multiple times in one step never
 *   mutates hint counters or advances cooldowns).
 * - Hard caps: <= 320 UTF-8 bytes, max 2 proactive hints per task, >= 6 steps cooldown
 *   between same-kind hints, empty string `''` on normal turns.
 * - 4 evidenced triggers only:
 *   1. `repeated_failure`: 3x identical (toolName, errorSignature) in last 8 results.
 *   2. `stale_verification`: previously verified artifact/target modified after verify.
 *   3. `post_compaction_anchor`: committed host compaction with active plan/pinned goal.
 *   4. `project_counterexample`: opt-in verified/refuted project fact (max 1).
 */

export const MAX_RUNTIME_HINT_BYTES = 320;
export const MAX_PROACTIVE_HINTS_PER_TASK = 2;
export const SAME_KIND_COOLDOWN_STEPS = 6;
export const FAILURE_WINDOW_SIZE = 8;
export const REPEATED_FAILURE_THRESHOLD = 3;

function trimUtf8Bytes(text, maxBytes = MAX_RUNTIME_HINT_BYTES) {
  if (typeof text !== 'string') return '';
  let out = text.trim();
  while (out.length > 0 && Buffer.byteLength(out, 'utf8') > maxBytes) {
    out = out.slice(0, -1);
  }
  return out;
}

export class RuntimeSignalTracker {
  constructor({ enabled = true, onHintEmitted = null } = {}) {
    this.enabled = Boolean(enabled);
    this.onHintEmitted = onHintEmitted;
    this.states = new Map(); // agentId -> per-task state
  }

  _stateFor(agentId) {
    const key = String(agentId ?? 'default');
    let st = this.states.get(key);
    if (!st) {
      st = {
        step: 0,
        recentResults: [], // bounded window of 8: { tool, ok, sig }
        activeHint: null, // { kind, text, step }
        emittedCount: 0,
        lastStepByKind: new Map(), // kind -> step when emitted
        projectRecallDone: false,
        history: [], // { kind, step, bytes }
      };
      this.states.set(key, st);
    }
    return st;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  advanceStep(agentId, stepNumber = null) {
    const st = this._stateFor(agentId);
    const nextStep = Number.isInteger(stepNumber) ? stepNumber : st.step + 1;
    if (nextStep !== st.step) {
      st.step = nextStep;
      // Clear hint from a prior turn only if it has ALREADY been delivered on an actual model request of an earlier step.
      if (st.activeHint && st.activeHint.deliveredStep !== null && st.activeHint.deliveredStep < st.step) {
        st.activeHint = null;
      }
    }
    return st.step;
  }

  _canEmit(st, kind, { forceCountBypass = false } = {}) {
    if (!this.enabled) return false;
    if (!forceCountBypass && st.emittedCount >= MAX_PROACTIVE_HINTS_PER_TASK) return false;
    const lastStep = st.lastStepByKind.get(kind);
    if (lastStep !== undefined && st.step - lastStep < SAME_KIND_COOLDOWN_STEPS) {
      return false;
    }
    return true;
  }

  _activateHint(agentId, st, kind, rawText, { forceCountBypass = false } = {}) {
    if (!this._canEmit(st, kind, { forceCountBypass })) return false;
    const text = trimUtf8Bytes(rawText, MAX_RUNTIME_HINT_BYTES);
    if (!text) return false;
    st.activeHint = { kind, text, step: st.step, deliveredStep: null };
    st.emittedCount += 1;
    st.lastStepByKind.set(kind, st.step);
    const record = { kind, step: st.step, bytes: Buffer.byteLength(text, 'utf8') };
    st.history.push(record);
    if (typeof this.onHintEmitted === 'function') {
      try {
        this.onHintEmitted(agentId, record);
      } catch {
        // Keep signal tracking non-fatal.
      }
    }
    return true;
  }

  /**
   * Trigger 1: 3x identical structured failure `(toolName, errorSignature)` in last 8 results.
   * Refusals (`GIH_*`, `USER_DENIED`, `PEER_DENY`) and cancellations (`ABORT_ERR`, `CANCELLED`,
   * `TIMEOUT`, `AbortError`) are excluded from business failure accumulation.
   * A successful execution of the same tool clears its failure history and active hint.
   */
  recordToolResult(agentId, { toolName, isError, errorCode = null, errorSignature = null, errorName = null }) {
    const st = this._stateFor(agentId);
    const tool = String(toolName ?? 'tool').slice(0, 48);

    if (!isError) {
      st.recentResults = st.recentResults.filter((r) => !(r.tool === tool && !r.ok));
      st.recentResults.push({ tool, ok: true, sig: 'ok' });
      if (st.recentResults.length > FAILURE_WINDOW_SIZE) {
        st.recentResults.shift();
      }
      if (st.activeHint?.kind === 'repeated_failure' && st.activeHint?.tool === tool) {
        st.activeHint = null;
      }
      return false;
    }

    const codeUpper = String(errorCode ?? '').toUpperCase();
    const isRefusalOrCancel =
      codeUpper.startsWith('GIH_') ||
      codeUpper === 'USER_DENIED' ||
      codeUpper === 'PEER_DENY' ||
      codeUpper === 'ABORT_ERR' ||
      codeUpper === 'CANCELLED' ||
      codeUpper === 'CANCELED' ||
      codeUpper === 'TIMEOUT' ||
      errorName === 'AbortError';
    if (isRefusalOrCancel) {
      return false;
    }

    const sig = String(errorCode ?? errorSignature ?? 'error').slice(0, 64);
    st.recentResults.push({ tool, ok: false, sig });
    if (st.recentResults.length > FAILURE_WINDOW_SIZE) {
      st.recentResults.shift();
    }

    let count = 0;
    for (const r of st.recentResults) {
      if (!r.ok && r.tool === tool && r.sig === sig) {
        count += 1;
      }
    }
    if (count >= REPEATED_FAILURE_THRESHOLD) {
      const emitted = this._activateHint(
        agentId,
        st,
        'repeated_failure',
        `GIH runtime: ${tool.slice(0, 32)} failed ${count}x (${sig}). Consider checking parameters, switching method, or inspecting the error before retrying.`
      );
      if (emitted && st.activeHint) {
        st.activeHint.tool = tool;
      }
      return emitted;
    }
    return false;
  }

  /**
   * Trigger 2: Previously verified artifact/target modified after verification.
   */
  recordArtifactInvalidated(agentId, { label = 'verified artifact' } = {}) {
    const st = this._stateFor(agentId);
    return this._activateHint(
      agentId,
      st,
      'stale_verification',
      `GIH runtime: ${String(label).slice(0, 48)} changed after prior verification. Re-verify the updated output before claiming it passes.`
    );
  }

  /**
   * Trigger 3: Host committed compaction (`compaction/summary` or `compaction/end`)
   * while an active plan or pinned working-memory goal exists.
   */
  recordHostCompaction(agentId, { hasActiveContract = false, summaryNote = '' } = {}) {
    if (!hasActiveContract) return false;
    const st = this._stateFor(agentId);
    const extra = summaryNote ? ` ${String(summaryNote).slice(0, 80)}` : '';
    return this._activateHint(
      agentId,
      st,
      'post_compaction_anchor',
      `GIH runtime: History was compacted with active plan/pinned constraints.${extra} Re-check active requirements before final delivery.`
    );
  }

  /**
   * Trigger 4: High-relevance verified/refuted project memory counterexample (max 1 per task).
   */
  offerProjectCounterexample(agentId, fact) {
    const st = this._stateFor(agentId);
    if (st.projectRecallDone || !fact || typeof fact.summary !== 'string') return false;
    const statusLabel = fact.status === 'refuted' ? 'refuted' : 'verified';
    const emitted = this._activateHint(
      agentId,
      st,
      'project_counterexample',
      `GIH project memory (${statusLabel}, optional): ${fact.summary.slice(0, 220)}`
    );
    if (emitted) st.projectRecallDone = true;
    return emitted;
  }

  /**
   * Pure, idempotent render for DSH `systemPrompt.context`.
   * Returns `''` on normal turns or when `runtimeHints === 'off'`.
   * Only marks the hint as delivered when `isRequestRender` is true (actual LLM request,
   * not the earlier pre-step context probe carrying `toolStep`).
   */
  render(agentId, { isRequestRender = true } = {}) {
    if (!this.enabled) return '';
    const st = this.states.get(String(agentId ?? 'default'));
    if (!st || !st.activeHint) return '';
    if (isRequestRender && st.activeHint.deliveredStep === null) {
      st.activeHint.deliveredStep = st.step;
    }
    return st.activeHint.text;
  }

  getHistory(agentId) {
    const st = this.states.get(String(agentId ?? 'default'));
    return st ? st.history.map((h) => ({ ...h })) : [];
  }

  clearHint(agentId) {
    const st = this.states.get(String(agentId ?? 'default'));
    if (st) st.activeHint = null;
  }

  disposeAgent(agentId) {
    this.states.delete(String(agentId ?? 'default'));
  }

  dispose() {
    this.states.clear();
  }
}

/**
 * Multi-Agent & Stigmergy Blackboard Orchestrator (WP4 — Section 9.2 / 9.3).
 * Provides flexible collaboration primitives (parallel fan-out, cold-start cross-verification,
 * CAS shared blackboard) without forcing any mandatory workflow.
 */

export class SubagentOrchestrator {
  constructor({ guard, observer = null }) {
    this.guard = guard;
    this.observer = observer;
    this.blackboard = new Map(); // key -> { key, value, version, owner, status, updatedAt }
  }

  /** Stigmergy blackboard write with optional Compare-And-Swap (expectedVersion). */
  blackboardWrite({ key, value, owner = 'main', status = 'open', expectedVersion = null }) {
    if (typeof key !== 'string' || !key.trim()) return { ok: false, error: 'Blackboard key must be a non-empty string.' };
    const existing = this.blackboard.get(key);
    const actualVersion = existing ? existing.version : 0;
    if (expectedVersion !== null && actualVersion !== expectedVersion) {
      return {
        ok: false,
        conflict: true,
        error: `CAS conflict on '${key}': expected v${expectedVersion}, actual v${actualVersion}.`,
        current: existing ? structuredClone(existing) : null,
      };
    }
    const next = {
      key,
      value: structuredClone(value),
      owner,
      status,
      version: actualVersion + 1,
      updatedAt: new Date().toISOString(),
    };
    this.blackboard.set(key, next);
    if (this.observer) {
      this.observer.recordEvent('blackboard/write', { key, owner, status, version: next.version });
    }
    return { ok: true, entry: structuredClone(next) };
  }

  /** Atomic CAS task claim on the shared blackboard (mirrors DSH ctx.agentTeams semantics). */
  blackboardClaim({ key, owner }) {
    if (!owner) return { ok: false, error: 'Claim owner is required.' };
    const existing = this.blackboard.get(key);
    if (!existing) return { ok: false, error: `Key '${key}' not found on blackboard.` };
    if (existing.status !== 'open' && !(existing.status === 'claimed' && existing.owner === owner)) {
      return {
        ok: false,
        conflict: true,
        error: `Key '${key}' cannot be claimed (status: '${existing.status}', owner: '${existing.owner}').`,
      };
    }
    return this.blackboardWrite({
      key,
      value: existing.value,
      owner,
      status: 'claimed',
      expectedVersion: existing.version,
    });
  }

  blackboardRead({ key = null, status = null } = {}) {
    if (key) {
      const item = this.blackboard.get(key);
      return item ? { found: true, entry: structuredClone(item) } : { found: false, key };
    }
    const entries = [...this.blackboard.values()]
      .filter((item) => !status || item.status === status)
      .map((item) => structuredClone(item));
    return { count: entries.length, entries };
  }

  /**
   * Executes N independent worker tasks in parallel with depth check & structured isolation.
   * Each task: { id, role, prompt, run?: async (task) => any }
   */
  async parallelFanout({ tasks = [], currentDepth = 0, defaultRunner }) {
    const depthCheck = this.guard.checkSubagentSpawn(currentDepth);
    if (!depthCheck.allowed) {
      return { ok: false, error: depthCheck.reason };
    }
    if (tasks.length === 0) {
      return { ok: false, error: 'At least one task is required for parallelFanout.' };
    }

    const startedAt = performance.now();
    const results = await Promise.all(
      tasks.map(async (task, idx) => {
        const id = task.id || `worker_${idx + 1}`;
        const role = task.role || 'worker';
        const runner = task.run || defaultRunner;
        if (typeof runner !== 'function') {
          return { id, role, ok: false, error: 'No runner provided.' };
        }
        try {
          const clonedTask = { ...structuredClone({ ...task, run: undefined }), id, depth: depthCheck.nextDepth };
          const output = await runner(clonedTask);
          return { id, role, ok: true, output };
        } catch (err) {
          return { id, role, ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      })
    );

    const durationMs = Math.round(performance.now() - startedAt);
    const succeeded = results.filter((r) => r.ok).length;
    if (this.observer) {
      this.observer.recordEvent('orchestrator/fanout', {
        count: tasks.length,
        depth: depthCheck.nextDepth,
        durationMs,
      });
    }

    return {
      ok: true,
      depth: depthCheck.nextDepth,
      durationMs,
      succeeded,
      failed: results.length - succeeded,
      results,
    };
  }

  /**
   * Cold-start independent cross-verification: passes ONLY cloned original task and candidate output
   * (stripping generator reasoning chain and shared mutable refs) to an independent verifier callback.
   */
  async crossVerify({ originalTask, candidateOutput, verifier, currentDepth = 0 }) {
    const depthCheck = this.guard.checkSubagentSpawn(currentDepth);
    if (!depthCheck.allowed) {
      return { ok: false, error: depthCheck.reason };
    }
    if (typeof verifier !== 'function') {
      return { ok: false, error: 'Verifier callback is required.' };
    }
    const cleanPayload = {
      originalTask: structuredClone(originalTask),
      candidateOutput: structuredClone(candidateOutput),
      isolatedColdStart: true,
    };
    try {
      const verdict = await verifier(cleanPayload);
      if (this.observer) {
        this.observer.recordEvent('orchestrator/cross_verify', { depth: depthCheck.nextDepth });
      }
      return {
        ok: true,
        isolatedColdStart: true,
        verdict,
      };
    } catch (err) {
      return {
        ok: false,
        isolatedColdStart: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

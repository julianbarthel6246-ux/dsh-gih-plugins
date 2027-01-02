/**
 * Open Context & Versioned Working-Memory Bridge (GIH-DSH 3.0 — Part 10).
 * Supports versioned, scoped, TTL-expirable, provenance-tracked working memory
 * with explicit conflict recording (never silently discards conflicting evidence),
 * context branching, and optional host compaction hooks.
 */

export class ContextMemoryBridge {
  constructor({ maxContextTokens = 128000, compactionHandler = null, tokenPressureProvider = null } = {}) {
    if (!Number.isFinite(maxContextTokens) || maxContextTokens <= 0) {
      throw new RangeError(`maxContextTokens must be a positive number, got ${maxContextTokens}`);
    }
    this.maxContextTokens = maxContextTokens;
    this.compactionHandler = compactionHandler;
    this.tokenPressureProvider = tokenPressureProvider;
    this.estimatedUsedTokens = 0;
    this.workingMemory = new Map(); // key -> { value, pinned, version, scope, provenance, expiresAt, updatedAt }
    this.conflicts = []; // { key, previous, incoming, detectedAt, resolved }
    this.branches = new Map();
    this.activeBranch = 'main';
    this.branches.set('main', { createdAt: new Date().toISOString(), workingMemorySnapshot: {} });
  }

  _pruneExpired(nowMs = Date.now()) {
    for (const [k, v] of this.workingMemory) {
      if (v.expiresAt && Date.parse(v.expiresAt) <= nowMs) {
        this.workingMemory.delete(k);
      }
    }
  }

  _snapshotCurrentWorkingMemory() {
    this._pruneExpired();
    return Object.fromEntries(
      [...this.workingMemory.entries()].map(([k, v]) => [k, structuredClone(v)])
    );
  }

  estimateTokens(text) {
    if (!text) return 0;
    return Math.ceil(String(text).length / 1.8);
  }

  updateUsage(messages = []) {
    let total = 0;
    for (const m of messages) {
      total += this.estimateTokens(typeof m === 'string' ? m : JSON.stringify(m));
    }
    this.estimatedUsedTokens = total;
    return this.getContextStatus();
  }

  setMaxContextTokens(newLimit) {
    if (!Number.isFinite(newLimit) || newLimit <= 0) {
      throw new RangeError(`maxContextTokens must be positive, got ${newLimit}`);
    }
    this.maxContextTokens = newLimit;
    return this.getContextStatus();
  }

  getContextStatus() {
    this._pruneExpired();
    let hostPressure = null;
    if (typeof this.tokenPressureProvider === 'function') {
      try {
        hostPressure = this.tokenPressureProvider() ?? null;
      } catch {
        hostPressure = null;
      }
    }
    const ratio = Number((this.estimatedUsedTokens / this.maxContextTokens).toFixed(4));
    const hasHostPressure =
      hostPressure &&
      (typeof hostPressure.pressureTokens === 'number' || typeof hostPressure.contextWindow === 'number');
    return {
      activeBranch: this.activeBranch,
      estimatedUsedTokens: this.estimatedUsedTokens,
      maxContextTokens: this.maxContextTokens,
      utilizationRatio: ratio,
      pressure: ratio > 0.8 ? 'high' : ratio > 0.55 ? 'medium' : 'low',
      workingMemoryKeys: [...this.workingMemory.keys()],
      unresolvedConflicts: this.conflicts.filter((c) => !c.resolved).length,
      branches: [...this.branches.keys()],
      measurementSource: hasHostPressure ? 'host_token_meter' : 'estimated',
      ...(hasHostPressure
        ? {
            hostTokenPressure: {
              pressureTokens: hostPressure.pressureTokens ?? null,
              contextWindow: hostPressure.contextWindow ?? null,
            },
          }
        : {}),
    };
  }

  setWorkingMemory(
    key,
    value,
    { pinned = false, force = false, scope = 'session', provenance = 'agent', ttlMs = null, detectConflicts = false } = {}
  ) {
    this._pruneExpired();
    if (!key) return { ok: false, error: 'Working memory key is required.' };
    const existing = this.workingMemory.get(key);
    if (existing?.pinned && !force) {
      return {
        ok: false,
        error: `Key '${key}' is pinned by user constraint and cannot be overwritten autonomously.`,
      };
    }

    let conflictRecorded = false;
    if (
      detectConflicts &&
      existing &&
      JSON.stringify(existing.value) !== JSON.stringify(value)
    ) {
      this.conflicts.push({
        conflictId: `conf_${this.conflicts.length + 1}`,
        key,
        previous: structuredClone(existing),
        incoming: { value: structuredClone(value), provenance, scope },
        detectedAt: new Date().toISOString(),
        resolved: false,
      });
      conflictRecorded = true;
    }

    const isPinned = force && pinned === false && existing?.pinned ? true : Boolean(pinned);
    const version = (existing?.version ?? 0) + 1;
    const expiresAt = typeof ttlMs === 'number' && ttlMs > 0 ? new Date(Date.now() + ttlMs).toISOString() : null;
    this.workingMemory.set(key, {
      value: structuredClone(value),
      pinned: isPinned,
      version,
      scope,
      provenance,
      expiresAt,
      updatedAt: new Date().toISOString(),
    });
    return { ok: true, key, version, pinned: isPinned, conflictRecorded };
  }

  getConflicts({ unresolvedOnly = true } = {}) {
    const list = unresolvedOnly ? this.conflicts.filter((c) => !c.resolved) : this.conflicts;
    return { count: list.length, conflicts: structuredClone(list) };
  }

  resolveConflict(conflictId, resolutionNote = '') {
    const c = this.conflicts.find((x) => x.conflictId === conflictId);
    if (!c) return { ok: false, error: `Conflict '${conflictId}' not found.` };
    c.resolved = true;
    c.resolutionNote = resolutionNote;
    c.resolvedAt = new Date().toISOString();
    return { ok: true, conflictId };
  }

  getWorkingMemory(key = null) {
    this._pruneExpired();
    if (key) {
      const item = this.workingMemory.get(key);
      return item ? { found: true, key, ...structuredClone(item) } : { found: false, key };
    }
    return {
      count: this.workingMemory.size,
      unresolvedConflicts: this.conflicts.filter((c) => !c.resolved).length,
      items: this._snapshotCurrentWorkingMemory(),
    };
  }

  deleteWorkingMemory(key) {
    this._pruneExpired();
    const item = this.workingMemory.get(key);
    if (!item) return { ok: false, error: `Key '${key}' not found.` };
    if (item.pinned) {
      return { ok: false, error: `Key '${key}' is pinned by user constraint and cannot be deleted autonomously.` };
    }
    this.workingMemory.delete(key);
    return { ok: true, deleted: key };
  }

  _saveActiveBranch() {
    const snap = this._snapshotCurrentWorkingMemory();
    const current = this.branches.get(this.activeBranch);
    this.branches.set(this.activeBranch, {
      createdAt: current.createdAt,
      workingMemorySnapshot: snap,
    });
    return snap;
  }

  createBranch(branchName) {
    if (!branchName) return { ok: false, error: 'Branch name is required.' };
    if (this.branches.has(branchName)) {
      return { ok: false, error: `Branch '${branchName}' already exists.` };
    }
    const currentSnap = this._saveActiveBranch();
    this.branches.set(branchName, {
      createdAt: new Date().toISOString(),
      workingMemorySnapshot: currentSnap,
    });
    this.activeBranch = branchName;
    return { ok: true, activeBranch: branchName, branches: [...this.branches.keys()] };
  }

  switchBranch(branchName) {
    if (!this.branches.has(branchName)) {
      return { ok: false, error: `Branch '${branchName}' does not exist.` };
    }
    if (branchName === this.activeBranch) {
      this._pruneExpired();
      return { ok: true, activeBranch: branchName, restoredKeys: [...this.workingMemory.keys()] };
    }
    this._saveActiveBranch();
    const br = this.branches.get(branchName);

    this.workingMemory.clear();
    for (const [k, v] of Object.entries(br.workingMemorySnapshot)) {
      this.workingMemory.set(k, structuredClone(v));
    }
    this.activeBranch = branchName;
    this._pruneExpired();
    return { ok: true, activeBranch: branchName, restoredKeys: [...this.workingMemory.keys()] };
  }

  async requestCompaction({ reason = 'model_requested' } = {}) {
    if (typeof this.compactionHandler === 'function') {
      try {
        const res = await this.compactionHandler({ reason, status: this.getContextStatus() });
        if (res === null || res === undefined) {
          return {
            ok: true,
            compacted: false,
            reason,
            note: 'Host compaction returned no compactable range.',
            status: this.getContextStatus(),
          };
        }
        return { ok: true, compacted: true, reason, result: res };
      } catch (err) {
        if (err?.code === 'busy' || err?.name === 'ManualCompactionError' && err?.code === 'busy') {
          return {
            ok: true,
            compacted: false,
            code: 'COMPACTION_BUSY',
            reason,
            note: 'Agent is active inside a tool turn; run /compact when idle.',
            status: this.getContextStatus(),
          };
        }
        return {
          ok: false,
          compacted: false,
          code: err?.code ?? 'COMPACTION_FAILED',
          reason,
          error: err instanceof Error ? err.message : String(err),
          status: this.getContextStatus(),
        };
      }
    }
    return {
      ok: true,
      compacted: false,
      reason,
      note: 'Host ctx.compaction handler not attached; returned status snapshot only.',
      status: this.getContextStatus(),
    };
  }
}

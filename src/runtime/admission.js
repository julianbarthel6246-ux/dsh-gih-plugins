/**
 * Native Execution Admission Controller (GIH-DSH v3.4, W3 — C01..C18).
 *
 * Implements the 4-stage real DSH tool pipeline without hijacking peer guards or approvals:
 * 1. `tools/pre-execute` (async waterfall): extract & resolve file targets + fingerprints,
 *    check host coverage (`C18`), never interfere with peer `ask`/`deny` (`C14`).
 * 2. `ctx.tools.guard` (sync, atomic, AFTER user approval): enforce `observe` (`C12`) vs
 *    `protect` concurrency limits (`C03`, `C05`, `C15`), Path B task claim checks (`C11`, `C13`),
 *    and all-or-nothing multi-target write leases/mutexes (`C06`, `C07`, `C08`).
 * 3. `tools/execute` (around-dispatch waterfall): re-verify target fingerprint against TOCTOU
 *    replacement during approval wait (`C16`) and wrap subagent calls in AsyncLocalStorage.
 * 4. `tools/result` (final settlement): strictly single-release token cleanup (`C04`),
 *    record successful mutations for post-verify invalidation (`C10` -> `GIH_STALE_ARTIFACT`).
 */

import {
  extractRawFileTargets,
  extractRawFileTargetsSync,
  hasTargetFingerprintChanged,
  normalizeTargetKey,
  resolveFileTargets,
  targetKeysOverlap,
} from './file-targets.js';

export class RuntimeAdmissionController {
  constructor({
    requestedMode = 'observe',
    maxManagedConcurrent = 10,
    correlation = null,
    onIntervention = null,
    onMutation = null,
  } = {}) {
    this.requestedMode = requestedMode; // 'off' | 'observe' | 'protect'
    this.policyGen = 1;
    this.maxManagedConcurrent = Number.isInteger(maxManagedConcurrent) ? maxManagedConcurrent : 10;
    this.correlation = correlation;
    this.onIntervention = onIntervention;
    this.onMutation = onMutation;

    this.pendingByToken = new Map(); // symbol -> prepared context from pre-execute
    this.reservationsByToken = new Map(); // symbol -> active atomic reservation (single-release C04)
    this.taskLeasesByRoot = new Map(); // rootId -> Map<leaseId, { owner, taskId, targets: [{lower, canonical}], runId }>
    this.opLocksByRoot = new Map(); // rootId -> Map<token, { owner, targets: [{lower, canonical}], fsKind }>
    this.mutationSeqByTarget = new Map(); // `${rootId}:${targetLower}` -> monotonic integer version
    this.artifactVersions = new Map(); // `${rootId}:${artifactId}` -> { targets: Map<targetLower, seq>, verifiedAt }
    this._leaseCounter = 0;
    this._mutationSeq = 0;
  }

  getEffectiveMode(requested = this.requestedMode) {
    if (requested === 'off' || requested === 'observe' || requested === 'protect') {
      return requested;
    }
    return 'observe';
  }

  updatePolicy({ requestedMode, maxManagedConcurrent } = {}) {
    let changed = false;
    if (requestedMode !== undefined && requestedMode !== this.requestedMode) {
      this.requestedMode = requestedMode;
      changed = true;
    }
    if (Number.isInteger(maxManagedConcurrent) && maxManagedConcurrent !== this.maxManagedConcurrent) {
      this.maxManagedConcurrent = maxManagedConcurrent;
      changed = true;
    }
    if (changed) this.policyGen += 1;
  }

  _emitIntervention(rootId, entry) {
    if (typeof this.onIntervention === 'function') {
      try {
        this.onIntervention(rootId, entry);
      } catch {
        // Never allow telemetry failure to break execution policy.
      }
    }
  }

  _taskLeasesFor(rootId) {
    const key = String(rootId ?? 'default');
    let m = this.taskLeasesByRoot.get(key);
    if (!m) {
      m = new Map();
      this.taskLeasesByRoot.set(key, m);
    }
    return m;
  }

  _opLocksFor(rootId) {
    const key = String(rootId ?? 'default');
    let m = this.opLocksByRoot.get(key);
    if (!m) {
      m = new Map();
      this.opLocksByRoot.set(key, m);
    }
    return m;
  }

  /**
   * Register a task-scoped write lease (e.g. from `reserve_batch` or `prepare_native_batch`).
   * Returns `{ ok: true, leaseId }` or `{ ok: false, code: 'GIH_WRITE_CONFLICT' }`.
   */
  acquireTaskLease({ rootId, owner, taskId = null, rawTargets = [], cwd = process.cwd(), runId = null }) {
    const normTargets = [];
    for (const p of rawTargets) {
      const n = normalizeTargetKey(p, { cwd });
      if (!n.ok) {
        return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: `Unresolvable lease target '${String(p)}'.` };
      }
      normTargets.push(n);
    }
    const taskLeases = this._taskLeasesFor(rootId);
    const opLocks = this._opLocksFor(rootId);

    for (const t of normTargets) {
      for (const existing of taskLeases.values()) {
        if (existing.owner === owner && (!taskId || existing.taskId === taskId)) continue;
        if (existing.targets.some((et) => targetKeysOverlap(t, et))) {
          return {
            ok: false,
            code: 'GIH_WRITE_CONFLICT',
            conflictTarget: t.canonical,
            heldBy: existing.owner,
            partialLease: false,
          };
        }
      }
      for (const lock of opLocks.values()) {
        if (lock.owner === owner) continue;
        if (lock.targets.some((lt) => targetKeysOverlap(t, lt))) {
          return {
            ok: false,
            code: 'GIH_WRITE_CONFLICT',
            conflictTarget: t.canonical,
            heldBy: lock.owner,
            partialLease: false,
          };
        }
      }
    }

    const leaseId = `lease_${++this._leaseCounter}`;
    taskLeases.set(leaseId, { leaseId, owner, taskId, runId, targets: normTargets });
    return { ok: true, leaseId, targets: normTargets };
  }

  releaseTaskLease(rootId, leaseId) {
    return this._taskLeasesFor(rootId).delete(leaseId);
  }

  releaseTaskLeasesByRun(rootId, runId) {
    if (!runId) return 0;
    const leases = this._taskLeasesFor(rootId);
    let count = 0;
    for (const [id, l] of leases) {
      if (l.runId === runId) {
        leases.delete(id);
        count += 1;
      }
    }
    return count;
  }

  releaseAllTaskLeasesForRoot(rootId) {
    const key = String(rootId ?? 'default');
    const leases = this.taskLeasesByRoot.get(key);
    const count = leases ? leases.size : 0;
    this.taskLeasesByRoot.delete(key);
    return count;
  }

  /**
   * Release task leases matching a `(rootId, taskId)` pair when a batch is released/closed.
   */
  releaseTaskLeasesByTask(rootId, taskId) {
    const leases = this._taskLeasesFor(rootId);
    let count = 0;
    for (const [id, l] of leases) {
      if (l.taskId === taskId) {
        leases.delete(id);
        count += 1;
      }
    }
    return count;
  }

  /**
   * Check whether a set of target keys conflicts with any active lease or op lock held by another actor.
   */
  findWriteConflict({ rootId, owner, taskId = null, targets = [], excludeToken = null }) {
    const taskLeases = this._taskLeasesFor(rootId);
    const opLocks = this._opLocksFor(rootId);

    for (const t of targets) {
      for (const lease of taskLeases.values()) {
        const sameOwner = lease.owner === owner;
        const sameTask = Boolean(taskId && lease.taskId === taskId);
        if (sameOwner || sameTask) continue;
        if (lease.targets.some((lt) => targetKeysOverlap(t, lt))) {
          return { kind: 'task_lease', conflictTarget: t.canonical, heldBy: lease.owner, leaseId: lease.leaseId };
        }
      }
      for (const [tok, lock] of opLocks) {
        if (excludeToken && tok === excludeToken) continue;
        // Same-actor concurrent op locks on the same file are also serialized in protect mode
        // so two parallel writes to the same file never silently interleave.
        if (lock.targets.some((lt) => targetKeysOverlap(t, lt))) {
          return { kind: 'operation_lock', conflictTarget: t.canonical, heldBy: lock.owner };
        }
      }
    }
    return null;
  }

  /**
   * Count active tentative subagent reservations for `rootId` (excludes already-started runs).
   */
  countTentativeSubagents(rootId) {
    const key = String(rootId ?? '');
    let count = 0;
    for (const res of this.reservationsByToken.values()) {
      if (res.kind === 'subagent' && res.rootId === key && !res.startedObserved) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Compute unified occupancy without double-counting live runs against `WorkBatchManager` units.
   */
  getUnifiedOccupancy({ rootId, workBatch = null, hostCapacityLimit = null, hostRunningCount = 0 } = {}) {
    const batchOcc = workBatch?.account?.getOccupancyCounts?.() ?? {
      cap: this.maxManagedConcurrent,
      occupied: 0,
      reserved: 0,
      dispatched: 0,
      running: 0,
      cancelRequested: 0,
      unknownInFlight: 0,
    };
    const tentative = this.countTentativeSubagents(rootId);
    const activeLinked = this.correlation ? this.correlation.countActiveRunsForRoot(rootId) : 0;

    // Count unlinked-to-batch active runs without double-counting runs already tracked in batchOcc.running
    const unbatchedActive = Math.max(0, activeLinked - batchOcc.running);
    const gihOccupied = batchOcc.reserved + batchOcc.dispatched + batchOcc.running + unbatchedActive + tentative;
    const occupied = Math.max(gihOccupied, Number.isInteger(hostRunningCount) ? hostRunningCount : 0);

    let effectiveCap = this.maxManagedConcurrent;
    if (Number.isInteger(hostCapacityLimit) && hostCapacityLimit >= 0) {
      effectiveCap = Math.min(effectiveCap, hostCapacityLimit);
    }
    return {
      cap: Math.max(0, effectiveCap),
      occupied,
      available: Math.max(0, effectiveCap - occupied),
      tentative,
      reserved: batchOcc.reserved,
      running: batchOcc.running + unbatchedActive,
      cancelRequested: batchOcc.cancelRequested,
    };
  }

  /**
   * Record pre-verification target version snapshot for a deliverable artifact (C10).
   */
  recordArtifactTargetSnapshot(rootId, artifactId, rawTargets = [], cwd = process.cwd()) {
    const map = new Map();
    for (const p of rawTargets) {
      const n = normalizeTargetKey(p, { cwd });
      if (!n.ok) continue;
      const curSeq = this.mutationSeqByTarget.get(`${rootId}:${n.lower}`) ?? 0;
      map.set(n.lower, curSeq);
    }
    this.artifactVersions.set(`${rootId}:${artifactId}`, {
      targets: map,
      verifiedAt: Date.now(),
    });
  }

  /**
   * Check whether any target bound to a previously verified artifact has been mutated since verification (C10).
   */
  checkArtifactFreshness(rootId, artifactId) {
    const snap = this.artifactVersions.get(`${rootId}:${artifactId}`);
    if (!snap) return { fresh: true, mutatedTargets: [] };
    const mutatedTargets = [];
    for (const [targetLower, seqAtVerify] of snap.targets) {
      const curSeq = this.mutationSeqByTarget.get(`${rootId}:${targetLower}`) ?? 0;
      if (curSeq > seqAtVerify) mutatedTargets.push(targetLower);
    }
    if (mutatedTargets.length > 0) {
      return { fresh: false, code: 'GIH_STALE_ARTIFACT', mutatedTargets };
    }
    return { fresh: true, mutatedTargets: [] };
  }

  /**
   * Stage 1: `tools/pre-execute` (async waterfall).
   */
  async handlePreExecute(exec, {
    rootId,
    fsKind = null,
    isSubagent = false,
    fs = null,
    workingDirectory = null,
    requestedMode = this.requestedMode,
    strictHostCoverage = false,
  } = {}) {
    const effective = this.getEffectiveMode(requestedMode);
    if (effective === 'off') return null;
    if (!fsKind && !isSubagent) return null;

    if (fsKind) {
      const isRemoteHost = exec?.host !== undefined && exec.host !== null && exec.host.kind !== undefined && exec.host.kind !== 'local';
      const isUnknownHost = exec?.host !== undefined && exec.host !== null && exec.host.kind === undefined;
      if (effective === 'protect' && (isUnknownHost || (isRemoteHost && strictHostCoverage))) {
        this._emitIntervention(rootId, {
          kind: 'admission',
          source: exec.name,
          actor: exec.agent?.id ?? 'unknown',
          decision: 'denied',
          code: 'GIH_COVERAGE_UNKNOWN',
          evidence: 'guard_denied',
        });
        return {
          kind: 'deny',
          reason: 'Host identity or filesystem coverage is unknown under protect mode (GIH_COVERAGE_UNKNOWN).',
          info: { name: 'GihAdmission', code: 'GIH_COVERAGE_UNKNOWN' },
        };
      }

      const rawRes = await extractRawFileTargets(fsKind, exec.arguments);
      if (!rawRes.ok) {
        if (effective === 'protect') {
          this._emitIntervention(rootId, {
            kind: 'admission',
            source: exec.name,
            actor: exec.agent?.id ?? 'unknown',
            decision: 'denied',
            code: rawRes.code,
            evidence: 'guard_denied',
          });
          return {
            kind: 'deny',
            reason: rawRes.error,
            info: { name: 'GihAdmission', code: rawRes.code },
          };
        }
        this._emitIntervention(rootId, {
          kind: 'admission',
          source: exec.name,
          actor: exec.agent?.id ?? 'unknown',
          decision: 'observed',
          code: rawRes.code,
          evidence: 'observation_only',
        });
        return null;
      }

      const resolved = await resolveFileTargets(rawRes.targets, {
        fs,
        workingDirectory,
        agent: exec.agent,
        signal: exec.signal,
      });
      if (!resolved.ok) {
        if (effective === 'protect') {
          this._emitIntervention(rootId, {
            kind: 'admission',
            source: exec.name,
            actor: exec.agent?.id ?? 'unknown',
            decision: 'denied',
            code: resolved.code,
            evidence: 'guard_denied',
          });
          return {
            kind: 'deny',
            reason: resolved.error,
            info: { name: 'GihAdmission', code: resolved.code },
          };
        }
        return null;
      }

      this.pendingByToken.set(exec.token, {
        kind: 'fs',
        fsKind,
        rootId: String(rootId),
        owner: exec.agent?.id ? String(exec.agent.id) : 'unknown',
        targets: resolved.targets,
        cwd: resolved.cwd,
        policyGen: this.policyGen,
        effective,
      });
      return null;
    }

    if (isSubagent) {
      this.pendingByToken.set(exec.token, {
        kind: 'subagent',
        rootId: String(rootId),
        owner: exec.agent?.id ? String(exec.agent.id) : 'unknown',
        declaredName: typeof exec.arguments?.name === 'string' ? exec.arguments.name : null,
        policyGen: this.policyGen,
        effective,
      });
    }
    return null;
  }

  /**
   * Stage 2: `ctx.tools.guard` (synchronous, atomic, runs AFTER user approval!).
   */
  handleGuard(exec, {
    rootId,
    fsKind = null,
    isSubagent = false,
    requestedMode = this.requestedMode,
    workBatch = null,
    hostCapacityLimit = null,
    hostRunningCount = 0,
    getCurrentGoalVersion = null,
    getCurrentEpoch = null,
    cwd: fallbackCwd = null,
  } = {}) {
    const effective = this.getEffectiveMode(requestedMode);
    if (effective === 'off') return undefined;
    if (!fsKind && !isSubagent) return undefined;

    const prepared = this.pendingByToken.get(exec.token) ?? null;
    const owner = exec.agent?.id ? String(exec.agent.id) : 'unknown';

    if (fsKind) {
      let targets = prepared?.targets ?? null;
      let cwd = prepared?.cwd ?? fallbackCwd ?? process.cwd();
      if (!targets) {
        const rawRes = extractRawFileTargetsSync(fsKind, exec.arguments);
        if (!rawRes.ok) {
          if (effective === 'protect') {
            return { reason: rawRes.error, info: { name: 'GihAdmission', code: rawRes.code } };
          }
          return undefined;
        }
        targets = [];
        for (const rt of rawRes.targets) {
          const n = normalizeTargetKey(rt.path, { cwd });
          if (!n.ok) {
            if (effective === 'protect') {
              return { reason: `Unresolvable target '${rt.path}'.`, info: { name: 'GihAdmission', code: 'GIH_UNRESOLVABLE_TARGET' } };
            }
            return undefined;
          }
          targets.push({ op: rt.op, rawPath: rt.path, canonical: n.canonical, lower: n.lower, fingerprint: null });
        }
      }

      const activeTaskId = this.correlation?.getActiveTaskIdForSession?.(exec.agent?.id) ?? null;
      const conflict = this.findWriteConflict({ rootId, owner, taskId: activeTaskId, targets, excludeToken: exec.token });
      if (conflict) {
        if (effective === 'observe') {
          this._emitIntervention(rootId, {
            kind: 'admission',
            source: exec.name,
            actor: owner,
            decision: 'observed',
            code: 'GIH_WRITE_CONFLICT',
            evidence: 'observation_only',
          });
          return undefined;
        }
        // All-or-nothing: acquire ZERO locks on any conflict (C07).
        this._emitIntervention(rootId, {
          kind: 'admission',
          source: exec.name,
          actor: owner,
          decision: 'denied',
          code: 'GIH_WRITE_CONFLICT',
          evidence: 'guard_denied',
        });
        return {
          reason: `Write conflict on '${conflict.conflictTarget}' (held by ${conflict.heldBy}).`,
          info: { name: 'GihAdmission', code: 'GIH_WRITE_CONFLICT' },
        };
      }

      if (effective === 'protect') {
        const opLocks = this._opLocksFor(rootId);
        opLocks.set(exec.token, { owner, targets, fsKind });
        this.reservationsByToken.set(exec.token, {
          kind: 'fs',
          fsKind,
          rootId: String(rootId),
          owner,
          targets,
          cwd,
          released: false,
        });
      }
      return undefined;
    }

    if (isSubagent) {
      const declaredName = typeof exec.arguments?.name === 'string' ? exec.arguments.name : null;
      let taskClaim = null;
      if (declaredName && this.correlation) {
        const check = this.correlation.inspectTaskClaim({
          rootSessionId: rootId,
          childName: declaredName,
          getCurrentGoalVersion,
          getCurrentEpoch,
        });
        if (check.found && !check.ok) {
          if (effective === 'observe') {
            this._emitIntervention(rootId, {
              kind: 'admission',
              source: exec.name,
              actor: owner,
              decision: 'observed',
              code: check.code,
              evidence: 'observation_only',
            });
            return undefined;
          }
          this._emitIntervention(rootId, {
            kind: 'admission',
            source: exec.name,
            actor: owner,
            decision: 'denied',
            code: check.code,
            evidence: 'guard_denied',
          });
          return {
            reason: check.reason,
            info: { name: 'GihAdmission', code: check.code },
          };
        }
        if (check.found && check.ok) {
          taskClaim = check.claim;
        }
      }

      const occ = this.getUnifiedOccupancy({ rootId, workBatch, hostCapacityLimit, hostRunningCount });
      // A Path B claim already holds a reserved unit inside workBatch; do not double-count it against itself.
      const neededSlots = taskClaim?.unitKey ? 0 : 1;
      if (occ.cap === 0 || occ.occupied + neededSlots > occ.cap) {
        if (effective === 'observe') {
          this._emitIntervention(rootId, {
            kind: 'admission',
            source: exec.name,
            actor: owner,
            decision: 'observed',
            code: 'GIH_CAPACITY',
            evidence: 'observation_only',
          });
          return undefined;
        }
        this._emitIntervention(rootId, {
          kind: 'admission',
          source: exec.name,
          actor: owner,
          decision: 'denied',
          code: 'GIH_CAPACITY',
          evidence: 'guard_denied',
        });
        return {
          reason: `Managed concurrency cap reached (${occ.occupied}/${occ.cap}).`,
          info: { name: 'GihAdmission', code: 'GIH_CAPACITY' },
        };
      }

      if (taskClaim && this.correlation) {
        const claimed = this.correlation.claimTaskClaim(taskClaim, exec.token);
        if (!claimed && effective === 'protect') {
          return {
            reason: 'Task binding was concurrently claimed by another call.',
            info: { name: 'GihAdmission', code: 'GIH_STALE_BINDING' },
          };
        }
      }

      this.reservationsByToken.set(exec.token, {
        kind: 'subagent',
        rootId: String(rootId),
        owner,
        taskClaim,
        startedObserved: false,
        released: false,
      });
    }
    return undefined;
  }

  /**
   * Stage 3: Check pre-approval fingerprint before dispatching a protected file mutation (C16).
   * Returns `null` if unchanged, or a DSH-compatible error result object if target changed.
   */
  async verifyBeforeDispatch(exec, { fs = null, workingDirectory = null } = {}) {
    const prepared = this.pendingByToken.get(exec.token);
    if (!prepared || prepared.kind !== 'fs' || prepared.effective !== 'protect') return null;

    const hasFingerprints = prepared.targets.some((t) => t.fingerprint !== null);
    if (!hasFingerprints) return null;

    const fresh = await resolveFileTargets(
      prepared.targets.map((t) => ({ op: t.op, path: t.rawPath })),
      { fs, workingDirectory, agent: exec.agent, signal: exec.signal }
    );
    if (!fresh.ok) {
      this.settleToken(exec.token, { isError: true });
      return {
        content: [{ type: 'text', text: `Error: target became unresolvable before dispatch (${fresh.code})` }],
        isError: true,
        error: { message: fresh.error, info: { name: 'GihAdmission', code: 'GIH_TARGET_CHANGED' } },
      };
    }

    for (let i = 0; i < prepared.targets.length; i += 1) {
      const before = prepared.targets[i].fingerprint;
      const after = fresh.targets[i].fingerprint;
      if (hasTargetFingerprintChanged(before, after)) {
        this._emitIntervention(prepared.rootId, {
          kind: 'admission',
          source: exec.name,
          actor: prepared.owner,
          decision: 'denied',
          code: 'GIH_TARGET_CHANGED',
          evidence: 'dispatch_aborted',
        });
        this.settleToken(exec.token, { isError: true });
        return {
          content: [{ type: 'text', text: `Error: target '${prepared.targets[i].rawPath}' changed after approval check (GIH_TARGET_CHANGED)` }],
          isError: true,
          error: {
            message: `Target '${prepared.targets[i].rawPath}' changed after pre-execute check.`,
            info: { name: 'GihAdmission', code: 'GIH_TARGET_CHANGED' },
          },
        };
      }
    }
    return null;
  }

  /**
   * Mark a tentative subagent reservation as having observed its `subagent/start` event.
   */
  markSubagentStartedByToken(token) {
    const res = this.reservationsByToken.get(token);
    if (res && res.kind === 'subagent') {
      res.startedObserved = true;
    }
  }

  _recordMutationTargets(rootId, targets) {
    if (!Array.isArray(targets) || targets.length === 0) return;
    this._mutationSeq += 1;
    const keyRoot = String(rootId);
    const mutatedKeys = [];
    for (const t of targets) {
      this.mutationSeqByTarget.set(`${keyRoot}:${t.lower}`, this._mutationSeq);
      mutatedKeys.push(t.lower);
    }
    const mutatedSet = new Set(mutatedKeys);
    const prefix = `${keyRoot}:`;
    const invalidatedArtifacts = [];
    for (const [entryKey, snap] of this.artifactVersions) {
      if (!entryKey.startsWith(prefix)) continue;
      for (const [targetLower, seqAtVerify] of snap.targets) {
        if (!mutatedSet.has(targetLower)) continue;
        const curSeq = this.mutationSeqByTarget.get(`${keyRoot}:${targetLower}`) ?? 0;
        if (curSeq > seqAtVerify) {
          invalidatedArtifacts.push(entryKey.slice(prefix.length));
          break;
        }
      }
    }
    if (typeof this.onMutation === 'function') {
      try {
        this.onMutation(keyRoot, mutatedKeys, this._mutationSeq, invalidatedArtifacts);
      } catch {
        // Keep settlement safe.
      }
    }
  }

  /**
   * Stage 4: `tools/result` final settlement. Strictly single-release per token (C04).
   */
  settleToken(token, { isError = false } = {}) {
    const prepared = this.pendingByToken.get(token) ?? null;
    this.pendingByToken.delete(token);
    const res = this.reservationsByToken.get(token);
    if (!res || res.released) {
      // In observe mode, no protect op-lock reservation is held, yet successful file writes
      // still advance mutation sequence so post-verification staleness (C10) is detected.
      if (!res && prepared?.kind === 'fs' && !isError) {
        this._recordMutationTargets(prepared.rootId, prepared.targets);
      }
      return { released: false };
    }
    res.released = true;
    this.reservationsByToken.delete(token);

    if (res.kind === 'fs') {
      this._opLocksFor(res.rootId).delete(token);
      if (!isError) {
        this._recordMutationTargets(res.rootId, res.targets);
      }
      return { released: true, kind: 'fs' };
    }

    if (res.kind === 'subagent') {
      return { released: true, kind: 'subagent' };
    }
    return { released: true };
  }

  /**
   * Clean up any active locks/reservations owned by a disposed agent or root.
   */
  disposeRoot(rootId) {
    const key = String(rootId ?? '');
    this.taskLeasesByRoot.delete(key);
    this.opLocksByRoot.delete(key);
    for (const [tok, p] of this.pendingByToken) {
      if (p.rootId === key) this.pendingByToken.delete(tok);
    }
    for (const [tok, r] of this.reservationsByToken) {
      if (r.rootId === key) this.reservationsByToken.delete(tok);
    }
    for (const k of this.mutationSeqByTarget.keys()) {
      if (k.startsWith(`${key}:`)) this.mutationSeqByTarget.delete(k);
    }
    for (const k of this.artifactVersions.keys()) {
      if (k.startsWith(`${key}:`)) this.artifactVersions.delete(k);
    }
  }

  dispose() {
    this.pendingByToken.clear();
    this.reservationsByToken.clear();
    this.taskLeasesByRoot.clear();
    this.opLocksByRoot.clear();
    this.mutationSeqByTarget.clear();
    this.artifactVersions.clear();
  }
}

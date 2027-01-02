/**
 * Root-Session Managed Concurrency, Budget, Write-Set & Epoch Accounting (GIH-DSH v3.3, WP-E3).
 *
 * - Tracks `reserved`, `dispatched`, `running`, `cancelRequested`, `unknownInFlight`, `terminal`.
 * - Enforces `maxManagedConcurrent` (0..16, default 3; counts advisors, excludes root Agent,
 *   and respects any lower host/user ceiling).
 * - Atomic synchronous reserve/commit with zero partial writes on failure.
 * - Idempotent `opKey` bound to (scope, action, normalizedParamDigest).
 * - Canonical write-set conflict detection (exact, parent/child, case-insensitive, aliases).
 * - Fencing epoch per (planId, goalVersion, revision) so stale results are archived only.
 */

import { createHash } from 'node:crypto';
import { posix as pathPosix } from 'node:path';
import { canonicalize } from './canonicalize.js';
import { MAX_MANAGED_CONCURRENT_LIMITS } from './exploration-policy.js';

export const DEFAULT_RESERVATION_TTL_MS = 60_000;

export const UNIT_STATES = Object.freeze([
  'planned',
  'reserved',
  'dispatched',
  'running',
  'completed',
  'failed',
  'cancelled',
  'released',
  'expired',
]);

const ACTIVE_OCCUPANCY_STATES = new Set(['reserved', 'dispatched', 'running']);
const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled', 'released', 'expired']);

/**
 * Canonicalize a write target path for conservative conflict detection.
 * Returns `{ ok: false }` if the target cannot be reliably normalized (treated as conflict).
 */
const WIN_DRIVE_RE = /^([a-zA-Z]):(\/.*)?$/;

export function canonicalizeWriteTarget(rawTarget, { baseDir = '/' } = {}) {
  if (typeof rawTarget !== 'string') {
    return { ok: false, reason: 'UNRESOLVABLE_WRITE_TARGET' };
  }
  const trimmed = rawTarget.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return { ok: false, reason: 'UNRESOLVABLE_WRITE_TARGET' };
  }
  const slashNorm = trimmed.replace(/\\/g, '/');
  const baseNorm = (typeof baseDir === 'string' && baseDir.trim() ? baseDir.trim() : '/').replace(/\\/g, '/');

  const targetDrive = slashNorm.match(WIN_DRIVE_RE);
  const baseDrive = baseNorm.match(WIN_DRIVE_RE);

  let canonical;
  if (targetDrive) {
    const drive = targetDrive[1].toLowerCase();
    const rest = pathPosix.resolve('/', targetDrive[2] || '/');
    canonical = `${drive}:${rest === '/' ? '/' : rest.replace(/\/+$/, '')}`;
  } else if (baseDrive) {
    const drive = baseDrive[1].toLowerCase();
    const baseRest = pathPosix.resolve('/', baseDrive[2] || '/');
    const resolved = pathPosix.resolve(baseRest, slashNorm);
    canonical = `${drive}:${resolved === '/' ? '/' : resolved.replace(/\/+$/, '')}`;
  } else {
    const basePosix = pathPosix.resolve('/', baseNorm);
    const resolved = pathPosix.resolve(basePosix, slashNorm);
    canonical = resolved.replace(/\/+$/, '') || '/';
  }

  return {
    ok: true,
    canonical,
    lower: canonical.toLowerCase(),
  };
}

function normalizeOverlapInput(input, opts) {
  if (Array.isArray(input)) {
    return input.map((item) =>
      item && typeof item === 'object' && 'ok' in item ? item : canonicalizeWriteTarget(item, opts)
    );
  }
  if (typeof input === 'string') {
    return [canonicalizeWriteTarget(input, opts)];
  }
  if (input && typeof input === 'object' && 'ok' in input) {
    return [input];
  }
  return [{ ok: false }];
}

function singleTargetsOverlap(a, b) {
  if (!a?.ok || !b?.ok) return true;
  if (a.lower === b.lower) return true;
  const aPrefix = a.lower.endsWith('/') ? a.lower : `${a.lower}/`;
  const bPrefix = b.lower.endsWith('/') ? b.lower : `${b.lower}/`;
  return b.lower.startsWith(aPrefix) || a.lower.startsWith(bPrefix);
}

/**
 * Returns true if two write targets (or target lists) overlap (same path, case-insensitive
 * match, or parent/child directory containment). Fails closed on unresolvable targets.
 */
export function writeTargetsOverlap(a, b, opts = {}) {
  const listA = normalizeOverlapInput(a, opts);
  const listB = normalizeOverlapInput(b, opts);
  if (listA.length === 0 || listB.length === 0) return false;
  for (const pa of listA) {
    for (const pb of listB) {
      if (singleTargetsOverlap(pa, pb)) return true;
    }
  }
  return false;
}

export function hashOpParams(scope, action, params) {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize({ scope, action, params })))
    .digest('hex')
    .slice(0, 24);
}

export class ResourceAccount {
  constructor({
    rootSessionId = null,
    maxManagedConcurrent = MAX_MANAGED_CONCURRENT_LIMITS.default,
    hostMaxConcurrent = null,
    userMaxConcurrent = null,
    hardBudgetLimit = null,
    budgetMeasurable = false,
  } = {}) {
    this.rootSessionId = rootSessionId;
    this.maxManagedConcurrent = Number.isInteger(maxManagedConcurrent)
      ? Math.max(MAX_MANAGED_CONCURRENT_LIMITS.min, Math.min(MAX_MANAGED_CONCURRENT_LIMITS.max, maxManagedConcurrent))
      : MAX_MANAGED_CONCURRENT_LIMITS.default;
    this.hostMaxConcurrent = Number.isInteger(hostMaxConcurrent) && hostMaxConcurrent >= 0 ? hostMaxConcurrent : null;
    this.userMaxConcurrent = Number.isInteger(userMaxConcurrent) && userMaxConcurrent >= 0 ? userMaxConcurrent : null;
    this.hardBudgetLimit = typeof hardBudgetLimit === 'number' && Number.isFinite(hardBudgetLimit) ? hardBudgetLimit : null;
    this.budgetMeasurable = Boolean(budgetMeasurable);

    this.units = new Map();
    this.opLedger = new Map();
    this.epochs = new Map();
    this.cumulative = {
      reservedCount: 0,
      dispatchedCount: 0,
      startedCount: 0,
      completedCount: 0,
      failedCount: 0,
      cancelledCount: 0,
      releasedCount: 0,
      expiredCount: 0,
      advisorRuns: 0,
      externalSideEffects: 0,
      totalObservedRunMs: 0,
    };
  }

  getEffectiveConcurrencyCap() {
    let cap = this.maxManagedConcurrent;
    if (this.hostMaxConcurrent !== null) cap = Math.min(cap, this.hostMaxConcurrent);
    if (this.userMaxConcurrent !== null) cap = Math.min(cap, this.userMaxConcurrent);
    return Math.max(0, cap);
  }

  updateEffectiveCap({ maxManagedConcurrent, hostMaxConcurrent, userMaxConcurrent } = {}) {
    if (Number.isInteger(maxManagedConcurrent)) {
      this.maxManagedConcurrent = Math.max(
        MAX_MANAGED_CONCURRENT_LIMITS.min,
        Math.min(MAX_MANAGED_CONCURRENT_LIMITS.max, maxManagedConcurrent)
      );
    }
    if (hostMaxConcurrent !== undefined) {
      this.hostMaxConcurrent = Number.isInteger(hostMaxConcurrent) && hostMaxConcurrent >= 0 ? hostMaxConcurrent : null;
    }
    if (userMaxConcurrent !== undefined) {
      this.userMaxConcurrent = Number.isInteger(userMaxConcurrent) && userMaxConcurrent >= 0 ? userMaxConcurrent : null;
    }
  }

  /**
   * Expire only un-dispatched `reserved` units whose TTL has elapsed.
   * Never expires `dispatched`, `running`, or `unknownInFlight` units.
   */
  expireReservations(now = Date.now()) {
    let expired = 0;
    for (const unit of this.units.values()) {
      if (unit.state === 'reserved' && now >= unit.expiresAt) {
        unit.state = 'expired';
        unit.endedAt = now;
        unit.terminalReason = 'reservation_ttl_expired';
        this.cumulative.expiredCount += 1;
        expired += 1;
      }
    }
    return expired;
  }

  getOccupancyCounts(now = Date.now()) {
    this.expireReservations(now);
    let reserved = 0;
    let dispatched = 0;
    let running = 0;
    let cancelRequested = 0;
    let unknownInFlight = 0;
    let terminal = 0;

    for (const u of this.units.values()) {
      if (u.state === 'reserved') reserved += 1;
      else if (u.state === 'dispatched') dispatched += 1;
      else if (u.state === 'running') running += 1;
      else if (TERMINAL_STATES.has(u.state)) terminal += 1;

      if (u.cancelRequested && !TERMINAL_STATES.has(u.state)) cancelRequested += 1;
      if (u.unknownInFlight && !TERMINAL_STATES.has(u.state)) unknownInFlight += 1;
    }

    const occupied = reserved + dispatched + running;
    const cap = this.getEffectiveConcurrencyCap();
    const available = Math.max(0, cap - occupied);
    return {
      cap,
      occupied,
      available,
      reserved,
      dispatched,
      running,
      cancelRequested,
      unknownInFlight,
      terminal,
    };
  }

  checkOpKey(scope, action, opKey, params) {
    if (!opKey) return { hit: false, conflict: false, digest: null };
    const ledgerKey = `${scope}:${action}:${opKey}`;
    const digest = hashOpParams(scope, action, params);
    const prev = this.opLedger.get(ledgerKey);
    if (!prev) return { hit: false, conflict: false, digest, ledgerKey };
    if (prev.digest !== digest) {
      return { hit: false, conflict: true, digest, ledgerKey };
    }
    return { hit: true, conflict: false, digest, ledgerKey, result: prev.result };
  }

  recordOpResult(ledgerKey, digest, result) {
    if (!ledgerKey) return;
    if (this.opLedger.size >= 512) {
      const oldest = this.opLedger.keys().next().value;
      this.opLedger.delete(oldest);
    }
    this.opLedger.set(ledgerKey, { digest, result });
  }

  ensureEpoch(planId, goalVersion, revision) {
    const existing = this.epochs.get(planId);
    if (existing && existing.goalVersion === goalVersion && existing.revision === revision) {
      return existing.epoch;
    }
    const nextEpoch = (existing?.epoch ?? 0) + 1;
    this.epochs.set(planId, { epoch: nextEpoch, goalVersion, revision });
    return nextEpoch;
  }

  isStaleEpoch(planId, epoch) {
    const current = this.epochs.get(planId);
    return Boolean(current && epoch < current.epoch);
  }

  checkWriteSetConflicts(candidateWriteSets = {}, { baseDir = '/' } = {}) {
    const normalizedCandidates = [];
    for (const [taskId, rawPaths] of Object.entries(candidateWriteSets)) {
      if (!Array.isArray(rawPaths)) {
        return {
          ok: false,
          code: 'UNRESOLVABLE_WRITE_TARGET',
          taskId,
          error: `Task '${taskId}' write target set must be an array of paths.`,
        };
      }
      const canonicalList = rawPaths.map((p) => canonicalizeWriteTarget(p, { baseDir }));
      for (const c of canonicalList) {
        if (!c.ok) {
          return {
            ok: false,
            code: 'UNRESOLVABLE_WRITE_TARGET',
            taskId,
            error: `Task '${taskId}' declared an unresolvable write target; conservatively treated as conflict.`,
          };
        }
      }
      normalizedCandidates.push({ taskId, paths: canonicalList });
    }

    for (let i = 0; i < normalizedCandidates.length; i++) {
      for (let j = i + 1; j < normalizedCandidates.length; j++) {
        const a = normalizedCandidates[i];
        const b = normalizedCandidates[j];
        for (const pa of a.paths) {
          for (const pb of b.paths) {
            if (writeTargetsOverlap(pa, pb)) {
              return {
                ok: false,
                code: 'WRITE_SET_CONFLICT',
                tasks: [a.taskId, b.taskId],
                conflictPaths: [pa.canonical, pb.canonical],
                error: `Write-set conflict between '${a.taskId}' (${pa.canonical}) and '${b.taskId}' (${pb.canonical}).`,
              };
            }
          }
        }
      }
    }

    for (const unit of this.units.values()) {
      if (!ACTIVE_OCCUPANCY_STATES.has(unit.state)) continue;
      if (!unit.writeTargets?.length) continue;
      for (const cand of normalizedCandidates) {
        for (const pc of cand.paths) {
          for (const pu of unit.writeTargets) {
            if (writeTargetsOverlap(pc, pu)) {
              return {
                ok: false,
                code: 'WRITE_SET_CONFLICT',
                tasks: [cand.taskId, unit.taskId],
                conflictPaths: [pc.canonical, pu.canonical],
                error: `Write-set conflict between '${cand.taskId}' (${pc.canonical}) and active unit '${unit.taskId}' (${pu.canonical}).`,
              };
            }
          }
        }
      }
    }

    return { ok: true, normalizedCandidates };
  }

  /**
   * Synchronous atomic batch reservation. Either all tasks reserve or none do.
   */
  reserveUnits({
    planId,
    batchId,
    goalVersion,
    revision,
    taskSpecs = [],
    ttlMs = DEFAULT_RESERVATION_TTL_MS,
    now = Date.now(),
    baseDir = '/',
  } = {}) {
    if (this.hardBudgetLimit !== null && !this.budgetMeasurable) {
      return {
        ok: false,
        code: 'BUDGET_UNVERIFIABLE',
        error: 'A hard paid budget limit is configured without verifiable metering; refusing new managed spend.',
      };
    }

    const occ = this.getOccupancyCounts(now);
    if (taskSpecs.length > occ.available) {
      return {
        ok: false,
        code: 'CONCURRENCY_LIMIT_EXCEEDED',
        requested: taskSpecs.length,
        available: occ.available,
        cap: occ.cap,
        occupied: occ.occupied,
        error: `Requested ${taskSpecs.length} managed slots but only ${occ.available} available (cap ${occ.cap}, occupied ${occ.occupied}).`,
      };
    }

    for (const spec of taskSpecs) {
      const existingActive = [...this.units.values()].find(
        (u) => u.planId === planId && u.taskId === spec.taskId && ACTIVE_OCCUPANCY_STATES.has(u.state)
      );
      if (existingActive) {
        return {
          ok: false,
          code: 'TASK_ALREADY_RESERVED',
          taskId: spec.taskId,
          existingBatchId: existingActive.batchId,
          error: `Task '${spec.taskId}' already has an active unit (${existingActive.state}) in batch '${existingActive.batchId}'.`,
        };
      }
    }

    const writeSetMap = {};
    for (const spec of taskSpecs) {
      if (spec.writePaths?.length) writeSetMap[spec.taskId] = spec.writePaths;
    }
    const wsCheck = this.checkWriteSetConflicts(writeSetMap, { baseDir });
    if (!wsCheck.ok) return wsCheck;

    const wsByTask = new Map(wsCheck.normalizedCandidates.map((c) => [c.taskId, c.paths]));
    const epoch = this.ensureEpoch(planId, goalVersion, revision);
    const safeTtl = Number.isFinite(ttlMs) ? Math.max(1000, Math.min(300_000, Math.floor(ttlMs))) : DEFAULT_RESERVATION_TTL_MS;
    const expiresAt = now + safeTtl;

    const committed = [];
    for (const spec of taskSpecs) {
      const unitKey = `${batchId}:${spec.taskId}`;
      const unit = {
        unitKey,
        batchId,
        planId,
        taskId: spec.taskId,
        role: spec.role ?? 'worker',
        isAdvisor: Boolean(spec.isAdvisor),
        goalVersion,
        revision,
        epoch,
        state: 'reserved',
        cancelRequested: false,
        unknownInFlight: false,
        writeTargets: wsByTask.get(spec.taskId) ?? [],
        readOnlyRequired: Boolean(spec.readOnlyRequired),
        reservedAt: now,
        expiresAt,
        dispatchedAt: null,
        startedAt: null,
        endedAt: null,
        runId: null,
        terminalReason: null,
      };
      this.units.set(unitKey, unit);
      this.cumulative.reservedCount += 1;
      committed.push(unit);
    }

    return {
      ok: true,
      epoch,
      expiresAt,
      units: committed,
      occupancy: this.getOccupancyCounts(now),
    };
  }

  markDispatched(unitKey, { runId = null, now = Date.now() } = {}) {
    const u = this.units.get(unitKey);
    if (!u || TERMINAL_STATES.has(u.state)) return u ?? null;
    if (u.state === 'reserved') {
      u.state = 'dispatched';
      u.dispatchedAt = now;
      this.cumulative.dispatchedCount += 1;
    }
    if (runId && !u.runId) u.runId = runId;
    return u;
  }

  markRunning(unitKey, { runId = null, epoch = undefined, now = Date.now() } = {}) {
    const u = this.units.get(unitKey);
    if (!u) return null;
    if (epoch !== undefined && (this.isStaleEpoch(u.planId, epoch) || epoch < u.epoch)) {
      return { ok: false, code: 'STALE_EPOCH', stale: true, unitKey, expectedEpoch: u.epoch, actualEpoch: epoch };
    }
    if (runId && !u.runId) u.runId = runId;
    if (TERMINAL_STATES.has(u.state)) {
      if (u.startedAt === null) {
        u.startedAt = now;
        if (u.endedAt !== null && u.endedAt >= now) {
          this.cumulative.totalObservedRunMs += u.endedAt - now;
        }
      }
      return u;
    }
    if (u.state !== 'running') {
      u.state = 'running';
      u.startedAt = now;
      u.unknownInFlight = false;
      this.cumulative.startedCount += 1;
      if (u.isAdvisor) this.cumulative.advisorRuns += 1;
    }
    return u;
  }

  markTerminal(unitKey, terminalState, { reason = null, epoch = undefined, now = Date.now() } = {}) {
    const u = this.units.get(unitKey);
    if (!u) return null;
    if (epoch !== undefined && (this.isStaleEpoch(u.planId, epoch) || epoch < u.epoch)) {
      return { ok: false, code: 'STALE_EPOCH', stale: true, unitKey, expectedEpoch: u.epoch, actualEpoch: epoch };
    }
    if (!['completed', 'failed', 'cancelled'].includes(terminalState)) return u;
    if (TERMINAL_STATES.has(u.state)) return u;

    u.state = terminalState;
    u.endedAt = now;
    u.unknownInFlight = false;
    u.terminalReason = reason;
    if (u.startedAt !== null && now >= u.startedAt) {
      this.cumulative.totalObservedRunMs += now - u.startedAt;
    }
    if (terminalState === 'completed') this.cumulative.completedCount += 1;
    else if (terminalState === 'failed') this.cumulative.failedCount += 1;
    else if (terminalState === 'cancelled') this.cumulative.cancelledCount += 1;
    return u;
  }

  markUnknownInFlight(unitKey, reason = 'timeout_or_unconfirmed') {
    const u = this.units.get(unitKey);
    if (!u || TERMINAL_STATES.has(u.state)) return u ?? null;
    u.unknownInFlight = true;
    u.terminalReason = reason;
    return u;
  }

  releaseUnits({ batchId, taskIds = null, reason = 'released', now = Date.now() } = {}) {
    const targetSet = Array.isArray(taskIds) && taskIds.length > 0 ? new Set(taskIds) : null;
    const released = [];
    const cancelRequested = [];
    const alreadyTerminal = [];

    for (const u of this.units.values()) {
      if (u.batchId !== batchId) continue;
      if (targetSet && !targetSet.has(u.taskId)) continue;

      if (u.state === 'reserved') {
        u.state = 'released';
        u.endedAt = now;
        u.terminalReason = reason;
        this.cumulative.releasedCount += 1;
        released.push(u.taskId);
      } else if (u.state === 'dispatched' || u.state === 'running') {
        u.cancelRequested = true;
        u.unknownInFlight = true;
        u.terminalReason = reason;
        cancelRequested.push({
          taskId: u.taskId,
          state: u.state,
          reconciliation: 'pending_host_terminal',
        });
      } else {
        alreadyTerminal.push({ taskId: u.taskId, state: u.state });
      }
    }

    return {
      released,
      cancelRequested,
      alreadyTerminal,
      occupancy: this.getOccupancyCounts(now),
    };
  }

  /**
   * Release all un-dispatched units belonging to a plan (or all plans when planId is null),
   * and mark dispatched/running units as cancelRequested pending host terminal confirmation.
   */
  releasePlanUnits({ planId = null, reason = 'plan_closed', now = Date.now() } = {}) {
    const released = [];
    const cancelRequested = [];
    for (const u of this.units.values()) {
      if (planId !== null && u.planId !== planId) continue;
      if (u.state === 'reserved') {
        u.state = 'released';
        u.endedAt = now;
        u.terminalReason = reason;
        this.cumulative.releasedCount += 1;
        released.push({ batchId: u.batchId, taskId: u.taskId });
      } else if (u.state === 'dispatched' || u.state === 'running') {
        u.cancelRequested = true;
        u.unknownInFlight = true;
        u.terminalReason = reason;
        cancelRequested.push({
          batchId: u.batchId,
          taskId: u.taskId,
          state: u.state,
          reconciliation: 'pending_host_terminal',
        });
      }
    }
    return {
      released,
      cancelRequested,
      occupancy: this.getOccupancyCounts(now),
    };
  }

  getSummary(now = Date.now()) {
    return {
      rootSessionId: this.rootSessionId,
      occupancy: this.getOccupancyCounts(now),
      cumulative: { ...this.cumulative },
      metering: {
        costMetered: this.budgetMeasurable,
        hardBudgetLimit: this.hardBudgetLimit,
        parentChildAttribution: 'unknown',
      },
    };
  }

  dispose() {
    this.units.clear();
    this.opLedger.clear();
    this.epochs.clear();
  }
}

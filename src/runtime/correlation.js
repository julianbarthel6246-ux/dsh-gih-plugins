/**
 * Native Subagent Dispatch Correlation & Child Boundary Injection
 * (GIH-DSH v3.4, W2 — Path A AsyncLocalStorage + Path B prepare_native_batch tickets).
 *
 * Guarantees:
 * - Path A: Zero-GIH-mention native subagent delegation correlates `tools/execute` ->
 *   `subagent/start` -> child `systemPrompt.context` -> `subagent/end` strictly via
 *   single-use AsyncLocalStorage ticket (no guessing by description, order, or candidates[0]).
 * - Path B: `prepare_native_batch` generates DSH-compliant short names (`[a-z][a-z0-9-]{0,31}`,
 *   never `lead`) bound to `(rootSessionId, planId, batchId, taskId, unitKey, goalVersion, epoch)`.
 * - C01: Unrelated subagent events record as `unknown` and occupy 0 reserved tasks.
 * - C02: Out-of-order sibling completion & repeated `end` events are idempotent.
 * - C11: Stale goal/revision/epoch tickets are rejected with `GIH_STALE_BINDING`.
 * - C13: Cross-root ticket replay is denied with zero private data leakage.
 * - C17: Late `end` of `run1` never terminates resumed `run2`, and `run2` never inherits `run1` rights.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const DSH_CHILD_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const DEFAULT_TICKET_TTL_MS = 30_000;
export const DEFAULT_CLAIM_TTL_MS = 120_000;

export function isValidDshChildName(name) {
  return typeof name === 'string' && name !== 'lead' && DSH_CHILD_NAME_RE.test(name);
}

/**
 * Generate a DSH-compliant short child name from a taskId, ensuring uniqueness against `takenNames`.
 */
export function allocateDshChildName(taskId, takenNames = new Set(), prefix = 'gih') {
  const slug = String(taskId ?? 'task')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');

  const build = (base, suffix = '') => {
    const maxBase = Math.max(1, 32 - suffix.length);
    const trimmed = base.slice(0, maxBase).replace(/-+$/g, '');
    const head = trimmed && /^[a-z]/.test(trimmed) ? trimmed : `${prefix}-${trimmed || 't'}`;
    return `${head.slice(0, maxBase)}${suffix}`;
  };

  let candidate = build(slug ? `${prefix}-${slug}` : `${prefix}-task`);
  if (candidate === 'lead' || takenNames.has(candidate) || !isValidDshChildName(candidate)) {
    let n = 1;
    while (n < 10000) {
      candidate = build(slug ? `${prefix}-${slug}` : `${prefix}-task`, `-${n}`);
      if (isValidDshChildName(candidate) && !takenNames.has(candidate)) break;
      n += 1;
    }
  }
  takenNames.add(candidate);
  return candidate;
}

function sanitizeBoundaryText(text, maxBytes = 480) {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  if (!trimmed) return '';
  let out = trimmed;
  while (out.length > 0 && Buffer.byteLength(out, 'utf8') > maxBytes) {
    out = out.slice(0, -1);
  }
  return out;
}

export class NativeCorrelationManager {
  constructor({ pluginEpoch = 1 } = {}) {
    this.pluginEpoch = pluginEpoch;
    this.dispatchAls = new AsyncLocalStorage();
    this.ticketsByDispatchId = new Map(); // dispatchId -> ticket
    this.ticketsByToken = new Map(); // tool execution symbol -> ticket
    this.claimsByRootAndName = new Map(); // `${rootId}:${childName}` -> Path B claim ticket
    this.claimsByNameGlobal = new Map(); // childName -> Set<rootId> (for cross-root replay detection)
    this.runsById = new Map(); // runId -> active/ended run record
    this.activeRunIdByChildId = new Map(); // childId -> latest active non-ended runId
    this.statsByRoot = new Map(); // rootId -> { started, linkedDispatch, linkedReservedTask, unknown, ended, accepted }
    this.onRunSettled = null; // optional callback (runRecord) => void
  }

  _statsFor(rootId) {
    const key = String(rootId ?? 'unknown');
    let st = this.statsByRoot.get(key);
    if (!st) {
      st = {
        started: 0,
        linkedDispatch: 0,
        linkedReservedTask: 0,
        unknown: 0,
        ended: 0,
        accepted: 0,
      };
      this.statsByRoot.set(key, st);
    }
    return st;
  }

  getStats(rootId) {
    const st = this._statsFor(rootId);
    return { ...st };
  }

  /**
   * Register a Path B claim ticket created by `org_manage.prepare_native_batch`.
   * Rejects invalid names or duplicate active claims within the same root.
   */
  registerTaskClaim({
    rootSessionId,
    planId,
    batchId = null,
    taskId,
    unitKey = null,
    goalVersion = 1,
    planRevision = 1,
    epoch = 1,
    childName,
    writeTargets = [],
    readOnlyRequired = false,
    boundaryText = '',
    role = 'worker',
    ttlMs = DEFAULT_CLAIM_TTL_MS,
    now = Date.now(),
  }) {
    if (!rootSessionId || !planId || !taskId) {
      return { ok: false, code: 'INVALID_CLAIM', error: 'Claim requires rootSessionId, planId, and taskId.' };
    }
    if (!isValidDshChildName(childName)) {
      return { ok: false, code: 'INVALID_CHILD_NAME', error: `Invalid DSH child name '${String(childName)}'.` };
    }
    const key = `${rootSessionId}:${childName}`;
    const existing = this.claimsByRootAndName.get(key);
    if (existing && !existing.consumed && existing.expiresAt > now) {
      return { ok: false, code: 'DUPLICATE_CHILD_NAME', error: `Name '${childName}' already has an active claim.` };
    }

    const claim = {
      claimId: `clm_${randomUUID().slice(0, 10)}`,
      rootSessionId: String(rootSessionId),
      planId: String(planId),
      batchId: batchId ? String(batchId) : null,
      taskId: String(taskId),
      unitKey: unitKey ? String(unitKey) : null,
      goalVersion,
      planRevision,
      epoch,
      childName,
      role: String(role ?? 'worker'),
      writeTargets: Array.isArray(writeTargets) ? [...writeTargets] : [],
      readOnlyRequired: Boolean(readOnlyRequired),
      boundaryText: sanitizeBoundaryText(boundaryText),
      createdAt: now,
      expiresAt: now + Math.max(1000, ttlMs),
      claimedByToken: null,
      consumed: false,
      invalidated: false,
    };
    this.claimsByRootAndName.set(key, claim);
    let roots = this.claimsByNameGlobal.get(childName);
    if (!roots) {
      roots = new Set();
      this.claimsByNameGlobal.set(childName, roots);
    }
    roots.add(claim.rootSessionId);
    return { ok: true, claim };
  }

  /**
   * Look up and validate a Path B claim by `(rootSessionId, childName)` without mutating it.
   * Detects cross-root replay (C13) and stale goal/epoch bindings (C11).
   */
  inspectTaskClaim({
    rootSessionId,
    childName,
    getCurrentGoalVersion = null,
    getCurrentEpoch = null,
    now = Date.now(),
  }) {
    if (!childName || typeof childName !== 'string') return { found: false };
    const key = `${rootSessionId}:${childName}`;
    const claim = this.claimsByRootAndName.get(key);
    if (!claim) {
      const otherRoots = this.claimsByNameGlobal.get(childName);
      if (otherRoots && [...otherRoots].some((r) => r !== String(rootSessionId))) {
        return {
          found: true,
          ok: false,
          code: 'GIH_CROSS_ROOT_REPLAY',
          reason: 'Claim name belongs to another root session.',
        };
      }
      return { found: false };
    }
    if (claim.invalidated || claim.expiresAt <= now) {
      return { found: true, ok: false, code: 'GIH_STALE_BINDING', reason: 'Task binding expired or invalidated.' };
    }
    if (claim.consumed || claim.claimedByToken !== null) {
      return { found: true, ok: false, code: 'GIH_STALE_BINDING', reason: 'Task binding was already claimed.' };
    }
    if (typeof getCurrentGoalVersion === 'function') {
      const currentGv = getCurrentGoalVersion(claim.planId);
      if (currentGv !== null && currentGv !== undefined && currentGv !== claim.goalVersion) {
        return {
          found: true,
          ok: false,
          code: 'GIH_STALE_BINDING',
          reason: `Task binding goal version ${claim.goalVersion} is stale (current ${currentGv}).`,
        };
      }
    }
    if (typeof getCurrentEpoch === 'function') {
      const currentEp = getCurrentEpoch(claim.planId);
      if (currentEp !== null && currentEp !== undefined && claim.epoch < currentEp) {
        return {
          found: true,
          ok: false,
          code: 'GIH_STALE_BINDING',
          reason: `Task binding epoch ${claim.epoch} is stale (current ${currentEp}).`,
        };
      }
    }
    return { found: true, ok: true, claim };
  }

  /**
   * Atomically claim a validated Path B ticket for a specific tool execution token.
   */
  claimTaskClaim(claim, token) {
    if (!claim || claim.consumed || claim.invalidated || claim.claimedByToken !== null) {
      return false;
    }
    claim.claimedByToken = token;
    return true;
  }

  /**
   * Release a Path B claim if the tool call was denied by another guard or failed before `subagent/start` (C04).
   */
  releaseClaimByToken(token) {
    for (const claim of this.claimsByRootAndName.values()) {
      if (claim.claimedByToken === token && !claim.consumed) {
        claim.claimedByToken = null;
        return true;
      }
    }
    return false;
  }

  /**
   * Invalidate all unconsumed claims for a plan when goal.version or revision changes (C11).
   */
  invalidatePlanClaims(planId, { rootSessionId = null } = {}) {
    let count = 0;
    for (const claim of this.claimsByRootAndName.values()) {
      if (claim.planId !== String(planId)) continue;
      if (rootSessionId && claim.rootSessionId !== String(rootSessionId)) continue;
      if (!claim.consumed) {
        claim.invalidated = true;
        claim.claimedByToken = null;
        count += 1;
      }
    }
    return count;
  }

  /**
   * Create a single-use Path A dispatch ticket right before invoking `next()` in `tools/execute`.
   */
  beginDispatch(exec, {
    rootSessionId,
    expectedProvider = null,
    taskClaim = null,
    boundaryText = '',
    ttlMs = DEFAULT_TICKET_TTL_MS,
    now = Date.now(),
  } = {}) {
    const dispatchId = `dsp_${randomUUID().slice(0, 10)}`;
    const ticket = {
      dispatchId,
      pluginEpoch: this.pluginEpoch,
      rootSessionId: String(rootSessionId ?? exec?.agent?.id ?? 'unknown'),
      parentSessionId: exec?.agent?.id ? String(exec.agent.id) : null,
      callId: exec?.callId ? String(exec.callId) : null,
      token: exec?.token ?? null,
      toolName: exec?.name ? String(exec.name) : null,
      declaredName: typeof exec?.arguments?.name === 'string' ? exec.arguments.name : null,
      expectedHost: exec?.host?.id ? String(exec.host.id) : 'local',
      expectedProvider: expectedProvider ? String(expectedProvider) : null,
      taskClaim: taskClaim ?? null,
      boundaryText: sanitizeBoundaryText(boundaryText || taskClaim?.boundaryText || ''),
      createdAt: now,
      expiresAt: now + Math.max(1000, ttlMs),
      consumed: false,
      resultSettled: false,
    };
    this.ticketsByDispatchId.set(dispatchId, ticket);
    if (ticket.token) this.ticketsByToken.set(ticket.token, ticket);
    return ticket;
  }

  runWithDispatch(ticket, fn) {
    return this.dispatchAls.run(ticket, fn);
  }

  /**
   * Handle host `subagent/start` event strictly without guesswork.
   */
  onSubagentStart(info, { rootSessionId = null, workBatch = null, now = Date.now() } = {}) {
    if (!info || typeof info !== 'object') return { matched: false, reason: 'invalid_event' };
    const childId = info.id ? String(info.id) : null;
    const runId = info.runId ? String(info.runId) : null;
    const parentId = info.parentSessionId ? String(info.parentSessionId) : null;

    const effectiveRoot = rootSessionId ? String(rootSessionId) : null;
    if (runId && this.runsById.has(runId)) {
      return { matched: false, duplicate: true, run: this.runsById.get(runId) };
    }

    const ticket = this.dispatchAls.getStore() ?? null;
    const ticketValid = Boolean(
      ticket &&
      !ticket.consumed &&
      ticket.expiresAt > now &&
      ticket.pluginEpoch === this.pluginEpoch &&
      parentId &&
      ticket.parentSessionId === parentId &&
      (info.local === true || (ticket.expectedProvider && info.provider === ticket.expectedProvider))
    );

    if (!ticketValid) {
      // Unrelated or external start event: NEVER bind to any reserved batch unit (C01, B1).
      if (effectiveRoot) {
        const st = this._statsFor(effectiveRoot);
        st.unknown += 1;
      }
      if (childId && runId) {
        const rec = {
          childId,
          runId,
          parentSessionId: parentId,
          rootSessionId: effectiveRoot,
          dispatchId: null,
          callId: null,
          linkedKind: 'unknown',
          taskClaim: null,
          boundaryText: '',
          provider: info.provider ?? null,
          local: Boolean(info.local),
          startedAt: now,
          endedAt: null,
          ended: false,
          stopReason: null,
        };
        this.runsById.set(runId, rec);
        this.activeRunIdByChildId.set(childId, runId);
        return { matched: false, linkedKind: 'unknown', run: rec };
      }
      return { matched: false, linkedKind: 'unknown', run: null };
    }

    // Consume ticket atomically (single use).
    ticket.consumed = true;
    const claim = ticket.taskClaim;
    if (claim) claim.consumed = true;

    const runRoot = ticket.rootSessionId;
    const st = this._statsFor(runRoot);
    st.started += 1;
    st.linkedDispatch += 1;

    let linkedKind = 'dispatch';
    if (claim && workBatch && childId && runId) {
      const boundUnit = workBatch.bindRunToUnit({
        planId: claim.planId,
        batchId: claim.batchId,
        taskId: claim.taskId,
        unitKey: claim.unitKey,
        runId,
        actor: childId,
        now,
      });
      if (boundUnit) {
        linkedKind = 'reserved_task';
        st.linkedReservedTask += 1;
        workBatch.recordHostSubagentEvent({
          kind: 'start',
          batchId: boundUnit.batchId,
          revision: String(boundUnit.revision),
          goal: String(boundUnit.goalVersion),
          actor: childId,
          runId,
          unitKey: boundUnit.unitKey,
        });
      }
    }

    const boundaryParts = [];
    if (ticket.boundaryText) boundaryParts.push(ticket.boundaryText);
    else if (claim) {
      boundaryParts.push(
        `GIH boundary: role=${claim.role}, task=${claim.taskId}, readOnly=${claim.readOnlyRequired ? 'true' : 'false'}.`
      );
      if (claim.writeTargets?.length) {
        boundaryParts.push(`Scoped write targets: ${claim.writeTargets.join(', ')}.`);
      }
    } else if (ticket.callId) {
      // Path A zero-GIH-mention concise non-sensitive run marker
      boundaryParts.push(`GIH-bound run: call=${ticket.callId}`);
    }

    const rec = {
      childId,
      runId,
      parentSessionId: parentId,
      rootSessionId: runRoot,
      dispatchId: ticket.dispatchId,
      callId: ticket.callId,
      token: ticket.token,
      linkedKind,
      taskClaim: claim ?? null,
      boundaryText: sanitizeBoundaryText(boundaryParts.join(' ')),
      provider: info.provider ?? null,
      local: Boolean(info.local),
      startedAt: now,
      endedAt: null,
      ended: false,
      stopReason: null,
    };
    if (runId) this.runsById.set(runId, rec);
    if (childId && runId) this.activeRunIdByChildId.set(childId, runId);
    return { matched: true, linkedKind, ticket, run: rec };
  }

  /**
   * Handle host `subagent/end` event strictly by `(runId, childId)`.
   * Idempotent (C02) and safe against late `end` of old run after resume (C17).
   */
  onSubagentEnd(info, { workBatch = null, now = Date.now() } = {}) {
    if (!info || typeof info !== 'object') return { matched: false, reason: 'invalid_event' };
    const childId = info.id ? String(info.id) : null;
    const runId = info.runId ? String(info.runId) : null;
    if (!runId) return { matched: false, reason: 'missing_run_id' };

    const rec = this.runsById.get(runId);
    if (!rec) return { matched: false, reason: 'unknown_run_id' };
    if (childId && rec.childId && rec.childId !== childId) {
      return { matched: false, reason: 'child_id_mismatch' };
    }
    if (rec.ended) {
      return { matched: true, duplicate: true, run: rec };
    }

    rec.ended = true;
    rec.endedAt = now;
    rec.stopReason = info.stopReason ?? 'completed';

    // Only clear activeRunIdByChildId if it still points to THIS exact runId (C17).
    if (rec.childId && this.activeRunIdByChildId.get(rec.childId) === runId) {
      this.activeRunIdByChildId.delete(rec.childId);
    }

    if (rec.rootSessionId && rec.linkedKind !== 'unknown') {
      this._statsFor(rec.rootSessionId).ended += 1;
    }

    const terminalState = rec.stopReason === 'completed' ? 'completed' : 'failed';
    if (rec.taskClaim && workBatch && rec.childId) {
      workBatch.recordHostSubagentEvent({
        kind: 'end',
        batchId: rec.taskClaim.batchId,
        revision: String(rec.taskClaim.planRevision),
        goal: String(rec.taskClaim.goalVersion),
        actor: rec.childId,
        runId,
        unitKey: rec.taskClaim.unitKey,
        terminalState,
      });
    }

    if (typeof this.onRunSettled === 'function') {
      try {
        this.onRunSettled(rec);
      } catch {
        // Keep lifecycle settlement resilient.
      }
    }
    return { matched: true, duplicate: false, run: rec };
  }

  /**
   * Release dispatch ticket state on `tools/result` (never drops a live active run).
   */
  settleDispatchToken(token) {
    const ticket = this.ticketsByToken.get(token);
    if (ticket) {
      ticket.resultSettled = true;
      this.ticketsByToken.delete(token);
      if (!ticket.consumed) {
        this.ticketsByDispatchId.delete(ticket.dispatchId);
      }
    }
    this.releaseClaimByToken(token);
  }

  /**
   * Return the boundary context string for a currently active, non-ended child run.
   * Never leaks parent prompts, sibling private data, or rights from an ended run (C13, C17).
   */
  renderChildBoundaryContext(agent) {
    const agentId = agent?.id ? String(agent.id) : null;
    if (!agentId) return '';
    const activeRunId = this.activeRunIdByChildId.get(agentId);
    if (!activeRunId) return '';
    const rec = this.runsById.get(activeRunId);
    if (!rec || rec.ended || rec.linkedKind === 'unknown') return '';
    return rec.boundaryText || '';
  }

  /**
   * Return the active bound taskId for a running child session (or null if unbound/ended).
   */
  getActiveTaskIdForSession(sessionId) {
    if (!sessionId) return null;
    const runId = this.activeRunIdByChildId.get(String(sessionId));
    if (!runId) return null;
    const rec = this.runsById.get(runId);
    if (!rec || rec.ended) return null;
    return rec.taskClaim?.taskId ?? null;
  }

  /**
   * Count active linked runs belonging to a root session (excluding root itself).
   */
  countActiveRunsForRoot(rootSessionId) {
    const key = String(rootSessionId ?? '');
    let count = 0;
    for (const rec of this.runsById.values()) {
      if (!rec.ended && rec.rootSessionId === key && rec.linkedKind !== 'unknown') {
        count += 1;
      }
    }
    return count;
  }

  getActiveRunIdsForRoot(rootSessionId) {
    const key = String(rootSessionId ?? '');
    const out = new Set();
    for (const rec of this.runsById.values()) {
      if (!rec.ended && rec.rootSessionId === key && rec.linkedKind !== 'unknown') {
        out.add(rec.runId);
      }
    }
    return out;
  }

  /**
   * Record that an agent's deliverable was accepted for status accounting.
   */
  recordAccepted(rootSessionId) {
    this._statsFor(rootSessionId).accepted += 1;
  }

  disposeRoot(rootSessionId) {
    const key = String(rootSessionId ?? '');
    for (const [k, claim] of this.claimsByRootAndName) {
      if (claim.rootSessionId === key) {
        this.claimsByRootAndName.delete(k);
        const roots = this.claimsByNameGlobal.get(claim.childName);
        if (roots) {
          roots.delete(key);
          if (roots.size === 0) this.claimsByNameGlobal.delete(claim.childName);
        }
      }
    }
    for (const [dId, t] of this.ticketsByDispatchId) {
      if (t.rootSessionId === key) {
        this.ticketsByDispatchId.delete(dId);
        if (t.token) this.ticketsByToken.delete(t.token);
      }
    }
    for (const [rId, rec] of this.runsById) {
      if (rec.rootSessionId === key && rec.ended) {
        this.runsById.delete(rId);
      }
    }
  }

  dispose() {
    this.ticketsByDispatchId.clear();
    this.ticketsByToken.clear();
    this.claimsByRootAndName.clear();
    this.claimsByNameGlobal.clear();
    this.runsById.clear();
    this.activeRunIdByChildId.clear();
    this.statsByRoot.clear();
  }
}

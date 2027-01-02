/**
 * Managed Parallel Work Batch Coordinator & Host-Observed Overlap/Qualification Tracker
 * (GIH-DSH v3.3, WP-E1 / E2 / E2a).
 *
 * - `preview_batch`: pure read (`executed: false`, `agentsStarted: 0`), DAG readiness,
 *   concurrency headroom, `time_quality` dual-objective split (earlyPreparable vs
 *   dependsOnFinalArtifact vs optionalCandidates), single-actor fallback.
 * - `reserve_batch`: atomic slot + write-set + epoch reservation with `opKey` idempotency,
 *   never spawns subagents implicitly.
 * - `release_batch`: releases un-dispatched slots; marks running units as `cancelRequested`
 *   pending host terminal confirmation.
 * - Records real host-observed subagent start/end intervals (`harness/overlap.mjs` schema)
 *   and artifact delivery / required check windows (`harness/qualified.mjs` schema).
 */

import { randomUUID } from 'node:crypto';
import { getPreferenceObjectives, validateResourcePreference, MAX_MANAGED_CONCURRENT_LIMITS } from './exploration-policy.js';
import { ResourceAccount, DEFAULT_RESERVATION_TTL_MS } from './resource-account.js';

function fail(code, error, extra = {}) {
  return { ok: false, code, executed: false, agentsStarted: 0, ...extra, error };
}

function validatePlanRef(plan, planId, revision, goalVersion, { checkClosed = false } = {}) {
  if (!plan) {
    return { ok: false, response: fail('PLAN_NOT_FOUND', `Plan '${String(planId)}' not found.`) };
  }
  if (checkClosed && plan.closed) {
    return { ok: false, response: fail('PLAN_CLOSED', `Plan '${plan.planId}' is already closed.`) };
  }
  if (revision !== null && plan.revision !== revision) {
    return {
      ok: false,
      response: fail('REVISION_MISMATCH', `Plan revision mismatch: expected ${plan.revision}, got ${revision}.`, {
        expectedRevision: plan.revision,
        actualRevision: revision,
      }),
    };
  }
  const planGoalVersion = plan.goalVersion ?? 1;
  if (goalVersion !== null && planGoalVersion !== goalVersion) {
    return {
      ok: false,
      response: fail('GOAL_VERSION_MISMATCH', `Goal version mismatch: expected ${planGoalVersion}, got ${goalVersion}.`, {
        expectedGoalVersion: planGoalVersion,
        actualGoalVersion: goalVersion,
      }),
    };
  }
  return { ok: true, planGoalVersion };
}

export class WorkBatchManager {
  constructor({
    rootSessionId = null,
    maxManagedConcurrent = MAX_MANAGED_CONCURRENT_LIMITS.default,
    defaultPreference = 'balanced',
    advisorSuggestions = 'onDemand',
    account = null,
  } = {}) {
    this.rootSessionId = rootSessionId ?? `root_${randomUUID().slice(0, 8)}`;
    this.defaultPreference = defaultPreference;
    this.advisorSuggestions = advisorSuggestions;
    this._sharedAccount = Boolean(account);
    this.account = account ?? new ResourceAccount({ rootSessionId: this.rootSessionId, maxManagedConcurrent });
    this.batches = new Map();
    this.clockId = `mono_${randomUUID().slice(0, 8)}`;
    this._clockOriginNs = process.hrtime.bigint();
    this._observedOverlapEvents = [];
    this._qualifiedWindows = new Map();
    this._runToUnit = new Map();
    this._actorToUnit = new Map();
    this._clockAnchored = false;
    this._eventCounter = 0;
  }

  anchorClock(originNs = process.hrtime.bigint()) {
    if (!this._clockAnchored && this._observedOverlapEvents.length === 0 && this._qualifiedWindows.size === 0) {
      this._clockOriginNs = originNs;
      this._clockAnchored = true;
    }
  }

  nowUs() {
    return Number((process.hrtime.bigint() - this._clockOriginNs) / 1000n);
  }

  nowMs() {
    return Math.floor(this.nowUs() / 1000);
  }

  /**
   * Pure-read batch preview (`executed: false`, `agentsStarted: 0`).
   */
  previewBatch(
    params = {},
    {
      plan = null,
      declaredToolNames = null,
      hostCapabilities = null,
      basePreference = this.defaultPreference,
    } = {}
  ) {
    const {
      planId = null,
      revision = null,
      goalVersion = null,
      taskIds = [],
      taskPreference = null,
      timeEstimates = null,
      deadlineMs = null,
      readOnlyRequired = false,
      advisorTaskIds = [],
    } = params;

    const refCheck = validatePlanRef(plan, planId, revision, goalVersion);
    if (!refCheck.ok) return refCheck.response;
    const { planGoalVersion } = refCheck;

    let effectivePreference = basePreference;
    let preferenceSource = 'session_default';
    if (taskPreference !== null && taskPreference !== undefined) {
      const check = validateResourcePreference(taskPreference);
      if (!check.valid || !check.value) {
        return fail('INVALID_TASK_PREFERENCE', check.error);
      }
      effectivePreference = check.value;
      preferenceSource = 'task_override';
    }

    const objectives = getPreferenceObjectives(effectivePreference);
    const taskMap = new Map((plan.tasks ?? []).map((t) => [t.id, t]));
    const requestedIds = Array.isArray(taskIds) && taskIds.length > 0 ? [...new Set(taskIds)] : [...taskMap.keys()];

    const ready = [];
    const blocked = [];
    const completedSet = new Set(
      (plan.tasks ?? []).filter((t) => t.status === 'completed' || t.status === 'verified').map((t) => t.id)
    );

    for (const id of requestedIds) {
      const t = taskMap.get(id);
      if (!t) {
        blocked.push({ taskId: id, reason: 'TASK_NOT_IN_PLAN' });
        continue;
      }
      if (t.status === 'cancelled' || t.status === 'superseded') {
        blocked.push({ taskId: id, reason: `TASK_${t.status.toUpperCase()}` });
        continue;
      }
      const unmet = (t.dependsOn ?? []).filter((dep) => !completedSet.has(dep));
      if (unmet.length > 0) {
        blocked.push({ taskId: id, reason: 'UNMET_DEPENDENCIES', unmetDependencies: unmet });
      } else {
        ready.push(id);
      }
    }

    const occ = this.account.getOccupancyCounts();
    const declared = declaredToolNames instanceof Set
      ? declaredToolNames
      : new Set(Array.isArray(declaredToolNames) ? declaredToolNames : []);
    const subagentAvailable =
      Boolean(hostCapabilities?.canSpawnSubagent) ||
      declared.has('subagent') ||
      [...declared].some((n) => /subagent|spawn_agent/i.test(n));

    const parallelizableSet = subagentAvailable && occ.available > 0
      ? ready.slice(0, occ.available)
      : [];

    const unknownConstraints = [];
    if (!timeEstimates || typeof timeEstimates !== 'object') {
      unknownConstraints.push('task_durations_unknown');
    }
    if (readOnlyRequired && hostCapabilities?.readOnlyIsolation !== true) {
      unknownConstraints.push('host_readonly_isolation_unverified');
    }
    if (!subagentAvailable) {
      unknownConstraints.push('host_subagent_tool_unavailable');
    }

    let dualObjectivePlan = null;
    if (effectivePreference === 'time_quality') {
      const earlyPreparable = [];
      const dependsOnFinalArtifact = [];
      const optionalCandidates = [];
      const unclassified = [];

      for (const id of requestedIds) {
        const t = taskMap.get(id);
        if (!t) continue;
        const kind = t.workKind ?? t.kind ?? null;
        const hasDeclaredDeps = Array.isArray(t.dependsOn);
        const deps = hasDeclaredDeps ? t.dependsOn : [];
        const isOptional = t.optional === true || kind === 'optional_candidate' || kind === 'candidate';
        const isFinalCheck = kind === 'final_verification' || t.requiresFinalArtifact === true;

        if (kind === 'unclassified' || (!kind && !hasDeclaredDeps && !isOptional && !isFinalCheck)) {
          unclassified.push(id);
        } else if (isFinalCheck || (deps.length > 0 && !isOptional)) {
          dependsOnFinalArtifact.push(id);
        } else if (isOptional) {
          optionalCandidates.push(id);
        } else {
          earlyPreparable.push(id);
        }
      }

      const risks = [];
      if (optionalCandidates.length > 0 && ready.length > occ.available) {
        risks.push('可选分支可能占用必需实施或验证准备的并发名额，需优先保障关键路径。');
      }
      if (dependsOnFinalArtifact.length > 0) {
        risks.push('终验必须绑定最终选定版本的内容摘要；替换候选或修改后旧通过记录失效。');
      }
      if (deadlineMs !== null && timeEstimates && typeof timeEstimates === 'object') {
        const knownDurs = requestedIds
          .map((id) => timeEstimates[id]?.durationMs)
          .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
        const minRequired = knownDurs.length > 0 ? Math.max(...knownDurs) : null;
        if (minRequired !== null && deadlineMs < minRequired) {
          risks.push(`DEADLINE_CONFLICT: 截止时间 (${deadlineMs}ms) 短于已知最短单项估时 (${minRequired}ms)，请披露缺口或调整范围，切勿跳过必需验证。`);
        }
      }
      if (!subagentAvailable || occ.available <= 1) {
        risks.push('当前并发名额不足或无子代理能力，可退回单人串行并复用已验证材料，不宣称并行提速。');
      }

      dualObjectivePlan = {
        earlyPreparable,
        dependsOnFinalArtifact,
        optionalCandidates,
        unclassified,
        mergeAndWaitRisks: risks,
        estimatedTimingsSource: timeEstimates ? 'caller_supplied_estimates_only' : 'unknown',
      };
    }

    const advisorWarnings = [];
    if (Array.isArray(advisorTaskIds) && advisorTaskIds.length > 0 && this.advisorSuggestions === 'off') {
      advisorWarnings.push('advisorSuggestions=off: 不主动推荐顾问角色。');
    }

    return {
      ok: true,
      executed: false,
      agentsStarted: 0,
      planId: plan.planId,
      revision: plan.revision,
      goalVersion: planGoalVersion,
      effectivePreference,
      preferenceSource,
      objectives,
      ready,
      blocked,
      parallelizableSet,
      concurrency: occ,
      subagentAvailable,
      unknownConstraints,
      singleActorFallback: {
        available: true,
        recommendedWhen: !subagentAvailable || occ.available < 2 || ready.length < 2,
        note: '可由主模型单人顺序完成，不强制拆分或派工。',
      },
      ...(dualObjectivePlan ? { dualObjectivePlan } : {}),
      ...(advisorWarnings.length > 0 ? { advisorWarnings } : {}),
    };
  }

  /**
   * Atomic reservation with opKey idempotency, write-set conflict check, and fencing epoch.
   * Never implicitly spawns subagents (`executed: false`, `agentsStarted: 0`).
   */
  reserveBatch(
    params = {},
    {
      plan = null,
      declaredToolNames = null,
      hostCapabilities = null,
      callerIsAdvisor = false,
      baseDir = '/',
      now = Date.now(),
    } = {}
  ) {
    const {
      planId = null,
      revision = null,
      goalVersion = null,
      taskIds = [],
      opKey = null,
      writeSets = {},
      ttlMs = DEFAULT_RESERVATION_TTL_MS,
      readOnlyRequired = false,
      advisorTaskIds = [],
    } = params;

    if (callerIsAdvisor) {
      return fail('ADVISOR_CANNOT_SPAWN', 'Advisors cannot recursively reserve or spawn additional managed workers/advisors.');
    }

    const refCheck = validatePlanRef(plan, planId, revision, goalVersion, { checkClosed: true });
    if (!refCheck.ok) return refCheck.response;
    const { planGoalVersion } = refCheck;

    if (!Array.isArray(taskIds) || taskIds.length === 0) {
      return fail('INVALID_TASK_IDS', 'reserve_batch requires a non-empty taskIds array.');
    }

    const uniqueTaskIds = [...new Set(taskIds)];
    if (uniqueTaskIds.length !== taskIds.length) {
      return fail('DUPLICATE_TASK_IDS', 'Duplicate taskIds in reserve_batch request.');
    }

    const advisorSet = new Set(Array.isArray(advisorTaskIds) ? advisorTaskIds : []);
    const opCheck = this.account.checkOpKey(plan.planId, 'reserve_batch', opKey, {
      planId: plan.planId,
      revision: plan.revision,
      goalVersion: planGoalVersion,
      taskIds: [...uniqueTaskIds].sort(),
      writeSets,
      readOnlyRequired: Boolean(readOnlyRequired),
      advisorTaskIds: [...advisorSet].sort(),
    });
    if (opCheck.conflict) {
      return fail('OPKEY_CONFLICT', `opKey '${opKey}' was already used with different parameters.`);
    }
    if (opCheck.hit) {
      return { ...opCheck.result, idempotentReplay: true };
    }

    if (readOnlyRequired && hostCapabilities?.readOnlyIsolation !== true) {
      return fail(
        'READONLY_ISOLATION_UNAVAILABLE',
        'Host cannot guarantee read-only isolation; refusing managed dispatch. Fall back to root model.'
      );
    }

    const taskMap = new Map((plan.tasks ?? []).map((t) => [t.id, t]));
    const completedSet = new Set(
      (plan.tasks ?? []).filter((t) => t.status === 'completed' || t.status === 'verified').map((t) => t.id)
    );

    const taskSpecs = [];
    for (const id of uniqueTaskIds) {
      const t = taskMap.get(id);
      if (!t) {
        return fail('TASK_NOT_IN_PLAN', `Task '${id}' not found in plan.`, { taskId: id });
      }
      const unmet = (t.dependsOn ?? []).filter((d) => !completedSet.has(d));
      if (unmet.length > 0) {
        return fail('UNMET_DEPENDENCIES', `Task '${id}' has unmet dependencies: ${unmet.join(', ')}.`, {
          taskId: id,
          unmetDependencies: unmet,
        });
      }
      const isAdvisor = advisorSet.has(id) || t.role === 'advisor';
      const hasWriteEntry = writeSets && Object.prototype.hasOwnProperty.call(writeSets, id) && writeSets[id] != null;
      if (hasWriteEntry && !Array.isArray(writeSets[id])) {
        return fail('UNRESOLVABLE_WRITE_TARGET', `Task '${id}' writeSet must be an array of paths.`, { taskId: id });
      }
      const writePaths = hasWriteEntry ? writeSets[id] : [];
      if (isAdvisor && writePaths.length > 0) {
        return fail('ADVISOR_WRITE_FORBIDDEN', `Advisor task '${id}' cannot hold write paths.`, { taskId: id });
      }
      taskSpecs.push({
        taskId: id,
        role: isAdvisor ? 'advisor' : (t.role ?? 'worker'),
        isAdvisor,
        writePaths,
        readOnlyRequired: Boolean(readOnlyRequired) || isAdvisor,
      });
    }

    const batchId = `batch_${randomUUID().slice(0, 10)}`;
    const reservationId = `res_${randomUUID().slice(0, 10)}`;
    const res = this.account.reserveUnits({
      planId: plan.planId,
      batchId,
      goalVersion: planGoalVersion,
      revision: plan.revision,
      taskSpecs,
      ttlMs,
      now,
      baseDir,
    });
    if (!res.ok) {
      return { ...res, executed: false, agentsStarted: 0 };
    }

    const declared = declaredToolNames instanceof Set
      ? declaredToolNames
      : new Set(Array.isArray(declaredToolNames) ? declaredToolNames : []);
    const subagentToolName = declared.has('subagent')
      ? 'subagent'
      : ([...declared].find((n) => /subagent|spawn_agent/i.test(n)) ?? null);

    const bindings = res.units.map((u) => ({
      taskId: u.taskId,
      unitKey: u.unitKey,
      role: u.role,
      isAdvisor: u.isAdvisor,
      epoch: u.epoch,
      expiresAt: u.expiresAt,
      state: u.state,
    }));

    this.batches.set(batchId, {
      batchId,
      reservationId,
      planId: plan.planId,
      revision: plan.revision,
      goalVersion: planGoalVersion,
      epoch: res.epoch,
      taskIds: uniqueTaskIds,
      createdAt: now,
      expiresAt: res.expiresAt,
    });

    const output = {
      ok: true,
      executed: false,
      agentsStarted: 0,
      batchId,
      reservationId,
      planId: plan.planId,
      revision: plan.revision,
      goalVersion: planGoalVersion,
      epoch: res.epoch,
      expiresAt: res.expiresAt,
      bindings,
      concurrency: res.occupancy,
      hostDispatchHint: subagentToolName
        ? {
            toolName: subagentToolName,
            note: '预留仅锁定名额与写集，不自动派工。请按需调用 prepare_assignment 后，通过宿主原生子代理工具发出独立调用。',
          }
        : {
            toolName: null,
            note: '当前步骤未见宿主子代理工具，可退回单人顺序执行，或先释放预留。',
          },
    };

    if (opCheck.ledgerKey) {
      this.account.recordOpResult(opCheck.ledgerKey, opCheck.digest, output);
    }
    return output;
  }

  /**
   * Release un-dispatched slots; mark dispatched/running units as cancelRequested.
   */
  releaseBatch(params = {}, { now = Date.now() } = {}) {
    const {
      batchId = null,
      taskIds = null,
      opKey = null,
      reason = 'released',
      planId = null,
    } = params;

    const batch = this.batches.get(batchId);
    if (!batch) {
      return { ok: false, code: 'BATCH_NOT_FOUND', error: `Batch '${String(batchId)}' not found.` };
    }
    if (planId && batch.planId !== planId) {
      return { ok: false, code: 'PLAN_MISMATCH', error: `Batch '${batchId}' belongs to plan '${batch.planId}', not '${planId}'.` };
    }

    const opCheck = this.account.checkOpKey(batch.planId, 'release_batch', opKey, {
      batchId,
      taskIds: Array.isArray(taskIds) ? [...taskIds].sort() : null,
      reason,
    });
    if (opCheck.conflict) {
      return { ok: false, code: 'OPKEY_CONFLICT', error: `opKey '${opKey}' was already used with different release parameters.` };
    }
    if (opCheck.hit) {
      return { ...opCheck.result, idempotentReplay: true };
    }

    const rel = this.account.releaseUnits({ batchId, taskIds, reason, now });
    const output = {
      ok: true,
      batchId,
      planId: batch.planId,
      epoch: batch.epoch,
      staleEpoch: this.account.isStaleEpoch(batch.planId, batch.epoch),
      reason,
      ...rel,
    };

    if (opCheck.ledgerKey) {
      this.account.recordOpResult(opCheck.ledgerKey, opCheck.digest, output);
    }
    return output;
  }

  /**
   * Explicitly correlate a reserved unit with a real host subagent runId / child actor.
   */
  bindRunToUnit({ planId = null, batchId = null, taskId = null, unitKey = null, runId = null, actor = null, now = Date.now() } = {}) {
    let unit = unitKey ? this.account.units.get(unitKey) : null;
    if (!unit && batchId && taskId) {
      unit = this.account.units.get(`${batchId}:${taskId}`) ?? null;
    }
    if (!unit && planId && taskId) {
      for (const u of this.account.units.values()) {
        if (u.planId === planId && u.taskId === taskId && ['reserved', 'dispatched', 'running'].includes(u.state)) {
          unit = u;
          break;
        }
      }
    }
    if (!unit) return null;
    this.account.markDispatched(unit.unitKey, { runId, now });
    if (runId) this._runToUnit.set(String(runId), unit.unitKey);
    if (actor) this._actorToUnit.set(String(actor), unit.unitKey);
    return unit;
  }

  _resolveUnitKeyForHostEvent({ unitKey = null, runId = null, actor = null, kind = 'start' } = {}) {
    if (unitKey && this.account.units.has(unitKey)) return unitKey;
    if (runId && this._runToUnit.has(String(runId))) return this._runToUnit.get(String(runId));
    if (actor && this._actorToUnit.has(String(actor))) return this._actorToUnit.get(String(actor));
    // Fallback for start events when an active batch has un-started reserved/dispatched units
    // and host subagent/start arrives before bind_assignment.
    if (kind === 'start') {
      const candidates = [...this.account.units.values()].filter(
        (u) => (u.state === 'reserved' || u.state === 'dispatched') && !u.runId
      );
      if (candidates.length > 0) {
        const picked = candidates[0];
        if (runId) this._runToUnit.set(String(runId), picked.unitKey);
        if (actor) this._actorToUnit.set(String(actor), picked.unitKey);
        return picked.unitKey;
      }
    }
    return null;
  }

  releasePlanBatches(planId = null, reason = 'plan_closed', { now = Date.now() } = {}) {
    return this.account.releasePlanUnits({ planId, reason, now });
  }

  /**
   * Record a real host-observed subagent start/end event for overlap verification (`harness/overlap.mjs`).
   */
  recordHostSubagentEvent({
    kind,
    batchId = null,
    revision = null,
    goal = null,
    actor,
    runId,
    unitKey = null,
    terminalState = 'completed',
    tUs = null,
  } = {}) {
    if (!['start', 'end'].includes(kind) || !actor || !runId) return null;
    const resolvedUnitKey = this._resolveUnitKeyForHostEvent({ unitKey, runId, actor, kind });
    const matchedUnit = resolvedUnitKey ? this.account.units.get(resolvedUnitKey) : null;
    const effectiveBatch = batchId ?? matchedUnit?.batchId ?? 'unbatched';
    const effectiveRev = revision ?? matchedUnit?.revision ?? '1';
    const effectiveGoal = goal ?? matchedUnit?.goalVersion ?? '1';

    const ts = Number.isSafeInteger(tUs) && tUs >= 0 ? tUs : this.nowUs();
    const ev = {
      clock: this.clockId,
      root: this.rootSessionId,
      batch: String(effectiveBatch),
      revision: String(effectiveRev),
      goal: String(effectiveGoal),
      actor: String(actor),
      run: String(runId),
      eventId: `ev_${++this._eventCounter}`,
      origin: 'host_observed',
      kind,
      tUs: ts,
    };
    this._observedOverlapEvents.push(ev);
    if (this._observedOverlapEvents.length > 512) this._observedOverlapEvents.shift();

    if (resolvedUnitKey) {
      if (kind === 'start') {
        this.account.markRunning(resolvedUnitKey, { runId });
      } else {
        const safeTerminal = ['completed', 'failed', 'cancelled'].includes(terminalState)
          ? terminalState
          : 'completed';
        this.account.markTerminal(resolvedUnitKey, safeTerminal);
      }
    }
    return ev;
  }

  getObservedOverlapEvents({ batchId = null } = {}) {
    if (!batchId) return this._observedOverlapEvents.map((e) => ({ ...e }));
    return this._observedOverlapEvents
      .filter((e) => e.batch === String(batchId))
      .map((e) => ({ ...e }));
  }

  /**
   * Track artifact delivery and required check pass/fail events (`harness/qualified.mjs` compatible).
   */
  initQualificationWindow({ goal = '1', contract = 'default', required = [] } = {}) {
    const key = `${goal}:${contract}`;
    const win = {
      root: this.rootSessionId,
      clock: this.clockId,
      goal: String(goal),
      contract: String(contract),
      required: [...new Set(required)],
      complete: false,
      events: [],
      firstPreviewMs: null,
      finalMs: null,
    };
    this._qualifiedWindows.set(key, win);
    return win;
  }

  recordQualificationEvent({
    goal = '1',
    contract = 'default',
    artifact,
    kind,
    check = undefined,
    ms = null,
    id = null,
  } = {}) {
    const key = `${goal}:${contract}`;
    const win = this._qualifiedWindows.get(key);
    if (!win || !artifact || !['preview', 'delivered', 'pass', 'fail'].includes(kind)) return null;

    if (kind === 'pass' || kind === 'fail') {
      if (typeof check !== 'string' || !win.required.includes(check)) return null;
    }

    const tMs = Number.isSafeInteger(ms) && ms >= 0 ? ms : this.nowMs();
    const eventId = id ?? `qev_${++this._eventCounter}`;
    const ev = {
      root: win.root,
      clock: win.clock,
      goal: win.goal,
      contract: win.contract,
      artifact: String(artifact),
      id: eventId,
      kind,
      ms: tMs,
      ...(check !== undefined ? { check: String(check) } : {}),
    };

    if (id !== null) {
      const existing = win.events.find((e) => e.id === eventId);
      if (existing) {
        const same =
          existing.artifact === ev.artifact &&
          existing.kind === ev.kind &&
          existing.ms === ev.ms &&
          existing.check === ev.check;
        return same ? { ...existing } : null;
      }
    }

    win.events.push(ev);
    if (kind === 'preview' && win.firstPreviewMs === null) {
      win.firstPreviewMs = tMs;
    }
    if (kind === 'delivered') {
      win.finalMs = win.finalMs === null ? tMs : Math.max(win.finalMs, tMs);
    }
    return ev;
  }

  computeQualifiedWindow({ goal = '1', contract = 'default', complete = true } = {}) {
    const key = `${goal}:${contract}`;
    const win = this._qualifiedWindows.get(key);
    if (!win) return null;
    const isComplete = Boolean(complete);

    let firstQualifiedDeliveryMs = null;
    if (isComplete && win.required.length > 0) {
      const byArtifact = new Map();
      for (const e of win.events) {
        if (e.kind === 'preview') continue;
        const a = byArtifact.get(e.artifact) ?? { delivered: Infinity, checks: new Map() };
        byArtifact.set(e.artifact, a);
        if (e.kind === 'delivered') {
          a.delivered = Math.min(a.delivered, e.ms);
        } else if (e.kind === 'pass' || e.kind === 'fail') {
          const c = a.checks.get(e.check) ?? { pass: Infinity, failed: false };
          if (e.kind === 'pass') c.pass = Math.min(c.pass, e.ms);
          else c.failed = true;
          a.checks.set(e.check, c);
        }
      }
      let best = Infinity;
      for (const a of byArtifact.values()) {
        let t = a.delivered;
        for (const req of win.required) {
          const c = a.checks.get(req);
          if (!c || c.failed) {
            t = Infinity;
            break;
          }
          t = Math.max(t, c.pass);
        }
        best = Math.min(best, t);
      }
      if (Number.isFinite(best)) firstQualifiedDeliveryMs = best;
    }

    return {
      root: win.root,
      clock: win.clock,
      goal: win.goal,
      contract: win.contract,
      required: [...win.required],
      complete: isComplete,
      events: win.events.map((e) => ({ ...e })),
      reportedMs: firstQualifiedDeliveryMs,
      firstPreviewMs: win.firstPreviewMs,
      firstQualifiedDeliveryMs,
      finalMs: win.finalMs,
    };
  }

  getLatestQualificationWindow(contract = null, { complete = true } = {}) {
    let targetWin = null;
    for (const win of this._qualifiedWindows.values()) {
      if (contract && win.contract !== String(contract)) continue;
      targetWin = win;
    }
    if (!targetWin) return null;
    return this.computeQualifiedWindow({ goal: targetWin.goal, contract: targetWin.contract, complete });
  }

  dispose() {
    this.batches.clear();
    this._observedOverlapEvents.length = 0;
    this._qualifiedWindows.clear();
    this._runToUnit.clear();
    this._actorToUnit.clear();
    // Only dispose account if owned exclusively by this manager (not shared root account).
    if (!this._sharedAccount) this.account.dispose();
  }
}

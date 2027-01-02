/**
 * Versioned Multi-Agent Organization Plan Engine (Schema v2, GIH-DSH v3.1 Section 8).
 *
 * Strictly separates:
 *   1. Participant Relation Graph (`relations[]` keyed by `id`/`relationId`) — allows
 *      cycles (mutual review) and multi-edges between the same pair of participants.
 *   2. Hard Task Dependency Graph (`tasks[].dependsOn`) — must be acyclic; any cycle
 *      is rejected atomically with the exact cycle path, leaving plan & revision intact.
 *
 * All mutations are atomic (validate on clone before commit), version-checked via
 * `expectedRevision`, and idempotent by `(action, planId, opKey)`.
 * Never spawns host agents: `activate_org` always returns `executed: false, agentsStarted: 0`.
 */

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonicalize } from './canonicalize.js';
import { makeId } from './shared.js';

export const MAX_PLAN_BYTES = 131072;
export const MAX_ROLES = 32;
export const MAX_RELATIONS = 128;
export const MAX_TASKS = 64;
export const MAX_DISSENTS = 64;

export const KNOWN_RELATION_KINDS = Object.freeze([
  'reviews',
  'assists',
  'checks_goal',
  'supervises',
  'coordinates',
  'critiques_org',
  'challenges',
  'hands_off_to',
  'consults',
]);

const MAX_OP_KEYS = 256;
const makePlanId = () => makeId('plan');
const failPlan = (code, error, extra = {}) => ({
  ok: false,
  code,
  ...extra,
  executed: false,
  agentsStarted: 0,
  ...(error !== undefined ? { error } : {}),
});

function stableHash(obj) {
  return createHash('sha256').update(JSON.stringify(canonicalize(obj))).digest('hex');
}

/**
 * Detect a cycle in the hard task dependency graph.
 * Returns null if acyclic, or an array representing the cycle path (e.g. ['ta', 'tb', 'ta']).
 */
export function findTaskDependencyCycle(tasks) {
  const byId = new Map();
  for (const t of tasks ?? []) {
    if (t?.id && !byId.has(t.id)) byId.set(t.id, t);
  }
  const color = new Map(); // 0=unvisited, 1=visiting, 2=done
  const stack = [];

  function dfs(id) {
    color.set(id, 1);
    stack.push(id);
    const task = byId.get(id);
    const deps = Array.isArray(task?.dependsOn) ? task.dependsOn : [];
    for (const dep of deps) {
      if (!byId.has(dep)) continue;
      const c = color.get(dep) ?? 0;
      if (c === 1) {
        const idx = stack.indexOf(dep);
        return [...stack.slice(idx), dep];
      }
      if (c === 0) {
        const cycle = dfs(dep);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    color.set(id, 2);
    return null;
  }

  for (const t of tasks) {
    if ((color.get(t.id) ?? 0) === 0) {
      const cycle = dfs(t.id);
      if (cycle) return cycle;
    }
  }
  return null;
}

/**
 * Validate a v2 organization plan without mutating it.
 * Distinguishes hard errors (`errors`, which block commit) from soft advisories (`warnings`).
 */
export function validateV2Plan(plan, { maxSubagentDepth = 3, hostCapabilities = null } = {}) {
  const errors = [];
  const warnings = [];

  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return { ok: false, errors: [{ code: 'INVALID_PLAN', field: 'plan', message: 'plan must be an object' }], warnings };
  }

  const byteLen = Buffer.byteLength(JSON.stringify(plan), 'utf8');
  if (byteLen > MAX_PLAN_BYTES) {
    errors.push({ code: 'PLAN_TOO_LARGE', field: 'plan', message: `Plan exceeds ${MAX_PLAN_BYTES} bytes (${byteLen})` });
    return { ok: false, errors, warnings };
  }

  if (plan.schemaVersion !== 2) {
    errors.push({ code: 'UNSUPPORTED_SCHEMA_VERSION', field: 'schemaVersion', message: 'Expected schemaVersion: 2' });
  }

  if (!plan.goal || typeof plan.goal !== 'object' || typeof plan.goal.objective !== 'string' || !plan.goal.objective.trim()) {
    errors.push({ code: 'INVALID_GOAL', field: 'goal.objective', message: 'goal.objective must be a non-empty string' });
  } else {
    const gv = plan.goal.version ?? 1;
    if (!Number.isInteger(gv) || gv < 1) {
      errors.push({ code: 'INVALID_GOAL_VERSION', field: 'goal.version', message: 'goal.version must be a positive integer' });
    }
  }

  const roles = Array.isArray(plan.roles) ? plan.roles : null;
  if (!roles || roles.length === 0) {
    errors.push({ code: 'EMPTY_ROLES', field: 'roles', message: 'roles must be a non-empty array' });
  } else if (roles.length > MAX_ROLES) {
    errors.push({ code: 'TOO_MANY_ROLES', field: 'roles', message: `roles exceeds limit ${MAX_ROLES}` });
  }

  const roleIds = new Set();
  if (roles) {
    for (let i = 0; i < roles.length; i++) {
      const r = roles[i];
      if (!r || typeof r.id !== 'string' || !r.id.trim()) {
        errors.push({ code: 'INVALID_ROLE_ID', field: `roles[${i}].id`, message: 'Role id must be a non-empty string' });
        continue;
      }
      if (roleIds.has(r.id)) {
        errors.push({ code: 'DUPLICATE_ROLE_ID', field: `roles[${i}].id`, message: `Duplicate role id '${r.id}'` });
      }
      roleIds.add(r.id);
      if (typeof r.duty !== 'string' || !r.duty.trim()) {
        warnings.push({ code: 'MISSING_ROLE_DUTY', field: `roles[${i}].duty`, message: `Role '${r.id}' has no duty description` });
      }
    }
  }

  const relations = Array.isArray(plan.relations) ? plan.relations : [];
  if (relations.length > MAX_RELATIONS) {
    errors.push({ code: 'TOO_MANY_RELATIONS', field: 'relations', message: `relations exceeds limit ${MAX_RELATIONS}` });
  }
  const relationIds = new Set();
  for (let i = 0; i < relations.length; i++) {
    const rel = relations[i];
    const rid = rel?.id ?? rel?.relationId;
    if (!rid || typeof rid !== 'string' || !rid.trim()) {
      errors.push({ code: 'MISSING_RELATION_ID', field: `relations[${i}].id`, message: 'Relation requires non-empty id/relationId' });
      continue;
    }
    if (relationIds.has(rid)) {
      errors.push({ code: 'DUPLICATE_RELATION_ID', field: `relations[${i}].id`, message: `Duplicate relationId '${rid}'` });
    }
    relationIds.add(rid);
    if (!roleIds.has(rel.from)) {
      errors.push({ code: 'DANGLING_RELATION_FROM', field: `relations[${i}].from`, message: `Unknown role '${rel.from}'` });
    }
    if (!roleIds.has(rel.to)) {
      errors.push({ code: 'DANGLING_RELATION_TO', field: `relations[${i}].to`, message: `Unknown role '${rel.to}'` });
    }
    if (typeof rel.kind !== 'string' || !rel.kind.trim()) {
      errors.push({ code: 'MISSING_RELATION_KIND', field: `relations[${i}].kind`, message: 'Relation requires non-empty kind' });
    } else if (!KNOWN_RELATION_KINDS.includes(rel.kind)) {
      warnings.push({
        code: 'CUSTOM_RELATION_KIND',
        field: `relations[${i}].kind`,
        message: `Custom relation kind '${rel.kind}' stored as descriptive metadata without automatic runtime semantics.`,
      });
    }
  }

  const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
  if (tasks.length > MAX_TASKS) {
    errors.push({ code: 'TOO_MANY_TASKS', field: 'tasks', message: `tasks exceeds limit ${MAX_TASKS}` });
  }
  const taskIds = new Set();
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (!t || typeof t.id !== 'string' || !t.id.trim()) {
      errors.push({ code: 'INVALID_TASK_ID', field: `tasks[${i}].id`, message: 'Task id must be a non-empty string' });
      continue;
    }
    if (taskIds.has(t.id)) {
      errors.push({ code: 'DUPLICATE_TASK_ID', field: `tasks[${i}].id`, message: `Duplicate task id '${t.id}'` });
    }
    taskIds.add(t.id);
    if (!roleIds.has(t.owner)) {
      errors.push({ code: 'DANGLING_TASK_OWNER', field: `tasks[${i}].owner`, message: `Task '${t.id}' references unknown owner '${t.owner}'` });
    }
  }
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (t?.dependsOn !== undefined && !Array.isArray(t.dependsOn)) {
      errors.push({
        code: 'INVALID_TASK_DEPENDENCY',
        field: `tasks[${i}].dependsOn`,
        message: `Task '${t.id}' dependsOn must be an array of task IDs`,
      });
      continue;
    }
    const deps = Array.isArray(t?.dependsOn) ? t.dependsOn : [];
    for (const dep of deps) {
      if (!taskIds.has(dep)) {
        errors.push({
          code: 'DANGLING_TASK_DEPENDENCY',
          field: `tasks[${i}].dependsOn`,
          message: `Task '${t.id}' depends on unknown task '${dep}'`,
        });
      }
    }
  }

  const cyclePath = findTaskDependencyCycle(tasks);
  if (cyclePath) {
    errors.push({
      code: 'HARD_DEPENDENCY_CYCLE',
      field: 'tasks',
      cyclePath,
      message: `Hard task dependency cycle detected: ${cyclePath.join(' -> ')}`,
    });
  }

  const limits = plan.limits ?? {};
  if (limits.maxNewAgents !== undefined && (!Number.isInteger(limits.maxNewAgents) || limits.maxNewAgents < 0)) {
    errors.push({ code: 'INVALID_LIMIT', field: 'limits.maxNewAgents', message: 'limits.maxNewAgents must be a non-negative integer' });
  }
  if (limits.maxReviewRounds !== undefined && (!Number.isInteger(limits.maxReviewRounds) || limits.maxReviewRounds < 0)) {
    errors.push({ code: 'INVALID_LIMIT', field: 'limits.maxReviewRounds', message: 'limits.maxReviewRounds must be a non-negative integer' });
  }
  if (limits.maxDepth !== undefined && (!Number.isInteger(limits.maxDepth) || limits.maxDepth < 0)) {
    errors.push({ code: 'INVALID_LIMIT', field: 'limits.maxDepth', message: 'limits.maxDepth must be a non-negative integer' });
  } else if (limits.maxDepth !== undefined && limits.maxDepth > maxSubagentDepth) {
    errors.push({
      code: 'DEPTH_LIMIT_EXCEEDED',
      field: 'limits.maxDepth',
      message: `limits.maxDepth (${limits.maxDepth}) exceeds guard maxSubagentDepth (${maxSubagentDepth})`,
    });
  }

  const ownersUsed = new Set(tasks.map((t) => t.owner));
  for (const r of roles ?? []) {
    if (!ownersUsed.has(r.id) && !relations.some((rel) => rel.from === r.id || rel.to === r.id)) {
      warnings.push({ code: 'UNASSIGNED_ROLE', field: `roles.${r.id}`, message: `Role '${r.id}' has no tasks or relations.` });
    }
  }

  const nonSelfRoles = (roles ?? []).filter((r) => r.binding !== 'self');
  if (hostCapabilities && nonSelfRoles.length > 0 && !hostCapabilities.canSpawnSubagent) {
    warnings.push({
      code: 'DEGRADATION_NO_SUBAGENT',
      field: 'roles',
      message: '当前宿主未提供子代理启动工具（subagent/subagent_fork），可由主代理自查执行，真实新增代理数保持 0。',
    });
  }

  return { ok: errors.length === 0, errors, warnings, cyclePath: cyclePath ?? null };
}

function normalizePlan(rawPlan) {
  const plan = structuredClone(rawPlan);
  plan.schemaVersion = 2;
  plan.planId = typeof plan.planId === 'string' && plan.planId.trim() ? plan.planId.trim() : makePlanId();
  plan.revision = Number.isInteger(plan.revision) && plan.revision >= 1 ? plan.revision : 1;
  plan.goal = {
    version: Number.isInteger(plan.goal?.version) && plan.goal.version >= 1 ? plan.goal.version : 1,
    source: plan.goal?.source ?? 'user',
    objective: plan.goal?.objective ?? '',
    constraints: Array.isArray(plan.goal?.constraints) ? [...plan.goal.constraints] : [],
    acceptance: Array.isArray(plan.goal?.acceptance) ? [...plan.goal.acceptance] : [],
  };
  plan.roles = (plan.roles ?? []).map((r) => ({
    id: r.id,
    duty: r.duty ?? '',
    binding: r.binding ?? 'unassigned',
    ...(r.modelHint ? { modelHint: r.modelHint } : {}),
  }));
  plan.relations = (plan.relations ?? []).map((rel) => ({
    id: rel.id ?? rel.relationId,
    from: rel.from,
    to: rel.to,
    kind: rel.kind,
    scope: rel.scope ?? '',
    ...(rel.when ? { when: rel.when } : {}),
    ...(rel.visibility ? { visibility: rel.visibility } : {}),
    ...(rel.stopWhen ? { stopWhen: rel.stopWhen } : {}),
  }));
  plan.tasks = (plan.tasks ?? []).map((t) => ({
    id: t.id,
    owner: t.owner,
    output: t.output ?? '',
    dependsOn: Array.isArray(t.dependsOn) ? [...t.dependsOn] : [],
    ...(Array.isArray(t.requiredFields) ? { requiredFields: [...t.requiredFields] } : {}),
    ...(typeof t.optional === 'boolean' ? { optional: t.optional } : {}),
    ...(typeof t.requiresFinalArtifact === 'boolean' ? { requiresFinalArtifact: t.requiresFinalArtifact } : {}),
    ...(typeof t.workKind === 'string' ? { workKind: t.workKind } : {}),
    ...(typeof t.kind === 'string' ? { kind: t.kind } : {}),
    ...(typeof t.role === 'string' ? { role: t.role } : {}),
    taskRevision: Number.isInteger(t.taskRevision) && t.taskRevision >= 1 ? t.taskRevision : 1,
    goalVersion: t.goalVersion ?? plan.goal.version,
    reviewState: t.reviewState ?? 'current',
    status: t.status ?? 'planned',
  }));
  plan.limits = {
    maxNewAgents: plan.limits?.maxNewAgents ?? 2,
    maxReviewRounds: plan.limits?.maxReviewRounds ?? 1,
    ...(plan.limits?.maxDepth !== undefined ? { maxDepth: plan.limits.maxDepth } : {}),
  };
  plan.mechanisms = Array.isArray(plan.mechanisms) ? [...plan.mechanisms] : [];
  plan.independence = {
    requested: plan.independence?.requested ?? 'none',
    observed: plan.independence?.observed ?? 'unknown',
  };
  plan.dissents = Array.isArray(plan.dissents) ? [...plan.dissents] : [];
  return plan;
}

export class OrganizationPlanManager {
  constructor({ maxSubagentDepth = 3 } = {}) {
    this.maxSubagentDepth = maxSubagentDepth;
    this.plans = new Map(); // planId -> { plan, state, createdAt, updatedAt, history }
    this.opKeys = new Map(); // `${action}:${planId}:${opKey}` -> { requestHash, response }
  }

  _checkOpKey(action, planId, opKey, payload) {
    if (!opKey) return null;
    const key = `${action}:${planId ?? '*'}:${opKey}`;
    const existing = this.opKeys.get(key);
    if (!existing) return null;
    const reqHash = stableHash(payload);
    if (existing.requestHash !== reqHash) {
      return {
        conflict: true,
        response: failPlan(
          'OP_KEY_CONFLICT',
          `Operation key '${opKey}' was already used with different parameters.`,
          { planId: planId ?? null }
        ),
      };
    }
    return { conflict: false, response: structuredClone(existing.response) };
  }

  _saveOpKey(action, planId, opKey, payload, response) {
    if (!opKey) return;
    const key = `${action}:${planId ?? '*'}:${opKey}`;
    this.opKeys.set(key, { requestHash: stableHash(payload), response: structuredClone(response) });
    while (this.opKeys.size > MAX_OP_KEYS) {
      this.opKeys.delete(this.opKeys.keys().next().value);
    }
  }

  sketchPlan(rawPlan, { opKey = null, hostCapabilities = null } = {}) {
    const planIdCandidate = typeof rawPlan?.planId === 'string' && rawPlan.planId.trim() ? rawPlan.planId.trim() : null;
    const cached = this._checkOpKey('sketch_org', planIdCandidate, opKey, rawPlan);
    if (cached) return cached.response;

    const validation = validateV2Plan(rawPlan, { maxSubagentDepth: this.maxSubagentDepth, hostCapabilities });
    if (!validation.ok) {
      return failPlan(validation.errors[0]?.code ?? 'INVALID_PLAN', undefined, {
        planId: planIdCandidate,
        revision: rawPlan?.revision ?? null,
        state: 'rejected',
        diagnostics: validation,
      });
    }

    const plan = normalizePlan(rawPlan);
    if (this.plans.has(plan.planId)) {
      const existing = this.plans.get(plan.planId);
      return failPlan(
        'PLAN_ALREADY_EXISTS',
        `Organization plan '${plan.planId}' already exists. Use revise_org to modify it.`,
        { planId: plan.planId, revision: existing.plan.revision, state: existing.state }
      );
    }
    const nowIso = new Date().toISOString();
    const record = {
      plan,
      state: 'sketched',
      createdAt: nowIso,
      updatedAt: nowIso,
      history: [{ ts: nowIso, action: 'sketched', revision: plan.revision, goalVersion: plan.goal.version }],
    };
    this.plans.set(plan.planId, record);

    const response = {
      ok: true,
      planId: plan.planId,
      revision: plan.revision,
      state: 'sketched',
      executed: false,
      agentsStarted: 0,
      plan: structuredClone(plan),
      diagnostics: validation,
    };
    this._saveOpKey('sketch_org', planIdCandidate, opKey, rawPlan, response);
    return response;
  }

  checkPlan({ planId, revision = null, hostCapabilities = null } = {}) {
    const rec = this.plans.get(planId);
    if (!rec) return failPlan('PLAN_NOT_FOUND', `Organization plan '${planId}' not found.`, { planId });
    if (revision != null && rec.plan.revision !== revision) {
      return failPlan('REVISION_MISMATCH', `Plan '${planId}' revision is ${rec.plan.revision}, not ${revision}.`, {
        planId,
        expectedRevision: revision,
        actualRevision: rec.plan.revision,
      });
    }
    const validation = validateV2Plan(rec.plan, { maxSubagentDepth: this.maxSubagentDepth, hostCapabilities });
    return {
      ok: validation.ok,
      planId: rec.plan.planId,
      revision: rec.plan.revision,
      state: rec.state,
      executed: false,
      agentsStarted: 0,
      goalVersion: rec.plan.goal.version,
      readyTasks: rec.plan.tasks.filter((t) => (t.dependsOn ?? []).length === 0).map((t) => t.id),
      hostCapabilities: hostCapabilities ?? null,
      diagnostics: validation,
    };
  }

  activatePlan({ planId, revision = null, opKey = null, hostCapabilities = null } = {}) {
    const cached = this._checkOpKey('activate_org', planId, opKey, { planId, revision });
    if (cached) return cached.response;

    const rec = this.plans.get(planId);
    if (!rec) return failPlan('PLAN_NOT_FOUND', `Organization plan '${planId}' not found.`, { planId });
    if (rec.state === 'closed') {
      return failPlan('PLAN_CLOSED', `Organization plan '${planId}' is closed and cannot be activated.`, {
        planId,
        revision: rec.plan.revision,
        state: rec.state,
      });
    }
    if (revision != null && rec.plan.revision !== revision) {
      return failPlan(
        'REVISION_CONFLICT',
        `Revision conflict on '${planId}': expected ${revision}, actual ${rec.plan.revision}.`,
        { planId, expectedRevision: revision, actualRevision: rec.plan.revision }
      );
    }
    const validation = validateV2Plan(rec.plan, { maxSubagentDepth: this.maxSubagentDepth, hostCapabilities });
    if (!validation.ok) {
      return failPlan(validation.errors[0]?.code ?? 'INVALID_PLAN', undefined, {
        planId,
        revision: rec.plan.revision,
        state: rec.state,
        diagnostics: validation,
      });
    }

    const nowIso = new Date().toISOString();
    rec.state = 'plan_applied';
    rec.updatedAt = nowIso;
    rec.history.push({ ts: nowIso, action: 'plan_applied', revision: rec.plan.revision });

    const response = {
      ok: true,
      planId: rec.plan.planId,
      revision: rec.plan.revision,
      state: 'plan_applied',
      executed: false,
      agentsStarted: 0,
      roleCount: rec.plan.roles.length,
      relationCount: rec.plan.relations.length,
      taskCount: rec.plan.tasks.length,
      diagnostics: validation,
    };
    this._saveOpKey('activate_org', planId, opKey, { planId, revision }, response);
    return response;
  }

  /**
   * Atomically revise a v2 plan on a clone, validating before commit.
   * Rejects stale `expectedRevision`, `goal.version` regressions, or invalid changes
   * (e.g., hard task cycles) without touching the stored plan or incrementing revision.
   */
  revisePlan({ planId, expectedRevision, changes = {}, reason = '', opKey = null, hostCapabilities = null, verifyDissentProvenance = null } = {}) {
    const cached = this._checkOpKey('revise_org', planId, opKey, { planId, expectedRevision, changes, reason });
    if (cached) return cached.response;

    const rec = this.plans.get(planId);
    if (!rec) return failPlan('PLAN_NOT_FOUND', `Organization plan '${planId}' not found.`, { planId });
    if (rec.state === 'closed') {
      return failPlan('PLAN_CLOSED', `Organization plan '${planId}' is already closed.`, {
        planId,
        revision: rec.plan.revision,
        state: 'closed',
      });
    }
    if (!Number.isInteger(expectedRevision) || rec.plan.revision !== expectedRevision) {
      return failPlan(
        'REVISION_CONFLICT',
        `Revision conflict on '${planId}': expected ${expectedRevision}, actual ${rec.plan.revision}.`,
        { planId, expectedRevision, actualRevision: rec.plan.revision, state: rec.state }
      );
    }

    const draft = structuredClone(rec.plan);
    const affectedTasks = [];

    if (changes.downscaleToSingle) {
      const keeper = typeof changes.downscaleToSingle === 'string' ? changes.downscaleToSingle : draft.roles[0]?.id || 'lead';
      const keepRole = draft.roles.find((r) => r.id === keeper) ?? { id: keeper, duty: '独立完成并自查', binding: 'self' };
      draft.roles = [{ ...keepRole, binding: 'self' }];
      draft.relations = [];
      draft.tasks = draft.tasks.map((t) => ({ ...t, owner: keepRole.id }));
      draft.limits.maxNewAgents = 0;
      draft.independence = { requested: 'none', observed: 'single_agent_self_check' };
    }

    if (Array.isArray(changes.addRoles)) {
      for (const r of changes.addRoles) draft.roles.push(structuredClone(r));
    }
    if (Array.isArray(changes.removeRoles)) {
      const rm = new Set(changes.removeRoles);
      draft.roles = draft.roles.filter((r) => !rm.has(r.id));
    }
    if (Array.isArray(changes.updateRoles)) {
      for (const upd of changes.updateRoles) {
        const idx = draft.roles.findIndex((r) => r.id === upd?.id);
        if (idx < 0) {
          return failPlan('ROLE_NOT_FOUND', `Role '${String(upd?.id)}' not found in plan '${planId}'.`, {
            planId,
            revision: rec.plan.revision,
            state: rec.state,
          });
        }
        draft.roles[idx] = { ...draft.roles[idx], ...upd, id: draft.roles[idx].id };
      }
    }

    if (Array.isArray(changes.addRelations)) {
      for (const rel of changes.addRelations) {
        draft.relations.push({
          ...structuredClone(rel),
          id: rel.id ?? rel.relationId,
        });
      }
    }
    if (Array.isArray(changes.removeRelations)) {
      const rm = new Set(changes.removeRelations);
      draft.relations = draft.relations.filter((r) => !rm.has(r.id));
    }

    if (Array.isArray(changes.addTasks)) {
      for (const t of changes.addTasks) {
        draft.tasks.push({
          ...structuredClone(t),
          dependsOn: Array.isArray(t.dependsOn) ? [...t.dependsOn] : [],
          ...(Array.isArray(t.requiredFields) ? { requiredFields: [...t.requiredFields] } : {}),
          ...(typeof t.optional === 'boolean' ? { optional: t.optional } : {}),
          ...(typeof t.requiresFinalArtifact === 'boolean' ? { requiresFinalArtifact: t.requiresFinalArtifact } : {}),
          ...(typeof t.workKind === 'string' ? { workKind: t.workKind } : {}),
          ...(typeof t.kind === 'string' ? { kind: t.kind } : {}),
          ...(typeof t.role === 'string' ? { role: t.role } : {}),
          taskRevision: 1,
          goalVersion: draft.goal.version,
          reviewState: 'current',
          status: t.status ?? 'planned',
        });
      }
    }
    if (Array.isArray(changes.removeTasks)) {
      const rm = new Set(changes.removeTasks);
      draft.tasks = draft.tasks.filter((t) => !rm.has(t.id));
      for (const id of rm) affectedTasks.push(id);
    }
    if (Array.isArray(changes.updateTasks)) {
      for (const upd of changes.updateTasks) {
        const idx = draft.tasks.findIndex((t) => t.id === upd?.id);
        if (idx < 0) {
          return failPlan('TASK_NOT_FOUND', `Task '${String(upd?.id)}' not found in plan '${planId}'.`, {
            planId,
            revision: rec.plan.revision,
            state: rec.state,
          });
        }
        const prevTask = draft.tasks[idx];
        const nextTask = { ...prevTask, ...upd, id: prevTask.id };
        const substantiveChanged =
          nextTask.owner !== prevTask.owner ||
          nextTask.output !== prevTask.output ||
          !isDeepStrictEqual(nextTask.dependsOn ?? [], prevTask.dependsOn ?? []) ||
          !isDeepStrictEqual(nextTask.requiredFields ?? null, prevTask.requiredFields ?? null) ||
          !isDeepStrictEqual(nextTask.acceptance ?? null, prevTask.acceptance ?? null);
        if (substantiveChanged) {
          nextTask.taskRevision = (prevTask.taskRevision ?? 1) + 1;
          nextTask.reviewState = 'needs_review';
          affectedTasks.push(nextTask.id);
        } else {
          nextTask.taskRevision = prevTask.taskRevision ?? 1;
        }
        draft.tasks[idx] = nextTask;
      }
    }

    let goalBumped = false;
    if (changes.updateGoal && typeof changes.updateGoal === 'object') {
      const prevVersion = draft.goal.version;
      const substantiveGoalChange =
        (changes.updateGoal.objective !== undefined && changes.updateGoal.objective !== draft.goal.objective) ||
        (changes.updateGoal.constraints !== undefined && !isDeepStrictEqual(changes.updateGoal.constraints, draft.goal.constraints)) ||
        (changes.updateGoal.acceptance !== undefined && !isDeepStrictEqual(changes.updateGoal.acceptance, draft.goal.acceptance));
      let nextVersion = substantiveGoalChange ? prevVersion + 1 : prevVersion;
      if (changes.updateGoal.version !== undefined) {
        if (!Number.isInteger(changes.updateGoal.version) || changes.updateGoal.version < 1) {
          return failPlan('INVALID_GOAL_VERSION', 'goal.version must be a positive integer.', {
            planId,
            revision: rec.plan.revision,
            state: rec.state,
          });
        }
        if (changes.updateGoal.version < prevVersion) {
          return failPlan(
            'GOAL_VERSION_REGRESSION',
            `goal.version cannot regress from ${prevVersion} to ${changes.updateGoal.version}.`,
            { planId, revision: rec.plan.revision, state: rec.state, currentGoalVersion: prevVersion, requestedGoalVersion: changes.updateGoal.version }
          );
        }
        if (substantiveGoalChange && changes.updateGoal.version === prevVersion) {
          return failPlan(
            'GOAL_VERSION_MUST_INCREMENT',
            `Substantive changes to goal objective, constraints, or acceptance cannot reuse goal.version ${prevVersion}.`,
            { planId, revision: rec.plan.revision, state: rec.state, currentGoalVersion: prevVersion, requestedGoalVersion: changes.updateGoal.version }
          );
        }
        nextVersion = changes.updateGoal.version;
      }
      draft.goal = {
        ...draft.goal,
        ...changes.updateGoal,
        version: nextVersion,
        source: changes.updateGoal.source ?? draft.goal.source,
      };
      if (nextVersion > prevVersion) {
        goalBumped = true;
        const preserveSet = new Set(changes.preserveValidTasks ?? []);
        for (const t of draft.tasks) {
          if (preserveSet.has(t.id)) {
            t.goalVersion = nextVersion;
            t.reviewState = 'reused_valid';
          } else {
            t.reviewState = 'needs_review';
            affectedTasks.push(t.id);
          }
        }
      }
    }

    if (changes.updateLimits && typeof changes.updateLimits === 'object') {
      draft.limits = { ...draft.limits, ...changes.updateLimits };
    }

    if (changes.addDissent && typeof changes.addDissent === 'object') {
      if (draft.dissents.length >= MAX_DISSENTS) {
        return failPlan('TOO_MANY_DISSENTS', `Dissents limit (${MAX_DISSENTS}) reached.`, {
          planId,
          revision: rec.plan.revision,
          state: rec.state,
        });
      }
      const dissentId = changes.addDissent.id || makeId('dis');
      if (draft.dissents.some((d) => d.id === dissentId)) {
        return failPlan('DUPLICATE_DISSENT_ID', `Duplicate dissent id '${dissentId}'.`, {
          planId,
          revision: rec.plan.revision,
          state: rec.state,
        });
      }
      const hasClaimedSource = Boolean(
        changes.addDissent.sourceSessionId ||
        changes.addDissent.sourceRunId ||
        changes.addDissent.sourceReceiptRef ||
        changes.addDissent.targetResultId
      );
      const prov =
        typeof verifyDissentProvenance === 'function'
          ? verifyDissentProvenance(planId, changes.addDissent)
          : hasClaimedSource
            ? { provenanceStatus: 'unverified_source', verified: false, unverifiedRefs: ['no_host_bridge'] }
            : { provenanceStatus: 'coordinator_note', verified: false, unverifiedRefs: [] };
      draft.dissents.push({
        id: dissentId,
        authorRole: changes.addDissent.authorRole ?? 'unknown',
        summary: changes.addDissent.summary ?? '',
        evidence: changes.addDissent.evidence ?? '',
        nextCheck: changes.addDissent.nextCheck ?? null,
        ...(changes.addDissent.sourceSessionId ? { sourceSessionId: String(changes.addDissent.sourceSessionId) } : {}),
        ...(changes.addDissent.sourceRunId ? { sourceRunId: String(changes.addDissent.sourceRunId) } : {}),
        ...(changes.addDissent.sourceReceiptRef ? { sourceReceiptRef: String(changes.addDissent.sourceReceiptRef) } : {}),
        ...(changes.addDissent.targetResultId ? { targetResultId: String(changes.addDissent.targetResultId) } : {}),
        provenanceStatus: prov.provenanceStatus,
        sourceVerified: prov.verified,
        ...(prov.unverifiedRefs?.length ? { unverifiedRefs: prov.unverifiedRefs } : {}),
        ...(prov.deliveryReceiptRef ? { deliveryReceiptRef: prov.deliveryReceiptRef } : {}),
        resolved: false,
        ts: new Date().toISOString(),
      });
    }

    const validation = validateV2Plan(draft, { maxSubagentDepth: this.maxSubagentDepth, hostCapabilities });
    if (!validation.ok) {
      return failPlan(validation.errors[0]?.code ?? 'INVALID_REVISION', undefined, {
        planId,
        revision: rec.plan.revision,
        state: rec.state,
        diagnostics: validation,
      });
    }

    draft.revision = rec.plan.revision + 1;
    const nowIso = new Date().toISOString();
    rec.plan = draft;
    rec.updatedAt = nowIso;
    rec.history.push({
      ts: nowIso,
      action: 'revised',
      revision: draft.revision,
      goalVersion: draft.goal.version,
      goalBumped,
      reason: String(reason || ''),
    });

    const response = {
      ok: true,
      planId: draft.planId,
      revision: draft.revision,
      state: rec.state,
      executed: false,
      agentsStarted: 0,
      goalVersion: draft.goal.version,
      goalBumped,
      affectedTasks: [...new Set(affectedTasks)],
      plan: structuredClone(draft),
      diagnostics: validation,
    };
    this._saveOpKey('revise_org', planId, opKey, { planId, expectedRevision, changes, reason }, response);
    return response;
  }

  closePlan({ planId, expectedRevision = null, inFlightRuns = [], unverifiedResults = [] } = {}) {
    const rec = this.plans.get(planId);
    if (!rec) return failPlan('PLAN_NOT_FOUND', `Organization plan '${planId}' not found.`, { planId });
    if (expectedRevision != null && rec.plan.revision !== expectedRevision) {
      return failPlan(
        'REVISION_CONFLICT',
        `Revision conflict on '${planId}': expected ${expectedRevision}, actual ${rec.plan.revision}.`,
        { planId, expectedRevision, actualRevision: rec.plan.revision }
      );
    }
    if (rec.state !== 'closed') {
      const nowIso = new Date().toISOString();
      rec.state = 'closed';
      rec.updatedAt = nowIso;
      rec.history.push({ ts: nowIso, action: 'closed', revision: rec.plan.revision });
    }

    return {
      ok: true,
      planId: rec.plan.planId,
      revision: rec.plan.revision,
      state: 'closed',
      executed: false,
      agentsStarted: 0,
      inFlightHostTasks: inFlightRuns,
      unverifiedResults,
      note:
        inFlightRuns.length > 0
          ? '本地组织安排已关闭；尚有宿主在途运行，本动作不会宣称它们已停止。'
          : '本地组织安排已关闭。',
    };
  }

  getPlan(planId) {
    return this.plans.get(planId) ?? null;
  }

  listPlans() {
    return [...this.plans.values()].map((r) => ({
      planId: r.plan.planId,
      revision: r.plan.revision,
      state: r.state,
      goalVersion: r.plan.goal.version,
      roleCount: r.plan.roles.length,
      relationCount: r.plan.relations.length,
      taskCount: r.plan.tasks.length,
    }));
  }

  /**
   * Project a v2 plan to legacy nodes/edges view without losing v2 source of truth.
   */
  projectToLegacyTopology(planId) {
    const rec = this.plans.get(planId);
    if (!rec) return null;
    return {
      nodes: rec.plan.roles.map((r) => ({
        id: r.id,
        kind: r.binding === 'self' ? 'orchestrator' : 'subagent',
        role: r.duty,
        status: 'planned',
        parentId: r.binding === 'self' ? null : 'main',
        depth: r.binding === 'self' ? 0 : 1,
      })),
      edges: rec.plan.relations.map((rel) => ({
        id: rel.id,
        from: rel.from,
        to: rel.to,
        relation: rel.kind,
        scope: rel.scope,
      })),
    };
  }

  snapshot() {
    return {
      plans: [...this.plans.entries()].map(([id, rec]) => [id, structuredClone(rec)]),
      opKeys: [...this.opKeys.entries()].map(([k, v]) => [k, structuredClone(v)]),
    };
  }

  restore(snap) {
    this.plans.clear();
    this.opKeys.clear();
    if (snap?.plans) {
      for (const [id, rec] of snap.plans) {
        this.plans.set(id, structuredClone(rec));
      }
    }
    if (snap?.opKeys) {
      for (const [k, v] of snap.opKeys) {
        this.opKeys.set(k, structuredClone(v));
      }
    }
  }

  shed() {
    const count = this.plans.size;
    this.plans.clear();
    this.opKeys.clear();
    return count;
  }
}

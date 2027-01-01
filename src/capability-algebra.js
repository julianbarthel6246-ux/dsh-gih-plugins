/**
 * Declarative Typed Capability Algebra Engine (GIH-DSH 3.0 — Part 8).
 * Supports serial, parallel, branch, bounded loop, map, filter, aggregate/reduce,
 * project, bind, independent verify, fallback, bounded retry, timeout, and
 * recoverable checkpoints — with static contract/version pinning and least-privilege
 * permission intersection, without executing arbitrary model-generated code.
 */

import { sha256Hex } from './composition-checker.js';

const MAX_LOOP_ITERATIONS = 50;
const MAX_RETRY_ATTEMPTS = 5;
const MAX_MAP_ITEMS = 1000;

function getPath(obj, path) {
  if (!path || path === '$') return obj;
  const clean = path.startsWith('$.') ? path.slice(2) : path;
  let cur = obj;
  for (const part of clean.split('.')) {
    if (cur == null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function resolveBinding(template, scope) {
  if (typeof template === 'string') {
    if (template === '$input') return scope.input;
    if (template === '$prev') return scope.prev;
    if (template === '$item') return scope.item;
    if (template === '$vars') return scope.vars;
    if (template.startsWith('$input.')) return getPath(scope.input, template.slice(7));
    if (template.startsWith('$prev.')) return getPath(scope.prev, template.slice(6));
    if (template.startsWith('$item.')) return getPath(scope.item, template.slice(6));
    if (template.startsWith('$vars.')) return getPath(scope.vars, template.slice(6));
    return template;
  }
  if (Array.isArray(template)) return template.map((v) => resolveBinding(v, scope));
  if (template && typeof template === 'object') {
    const out = Object.create(null);
    for (const [k, v] of Object.entries(template)) {
      out[k] = resolveBinding(v, scope);
    }
    return out;
  }
  return template;
}

function projectFields(value, mapping) {
  if (!mapping || typeof mapping !== 'object') return value;
  const out = Object.create(null);
  for (const [targetKey, sourcePath] of Object.entries(mapping)) {
    out[targetKey] = getPath(value, sourcePath);
  }
  return out;
}

export function evaluatePredicate(pred, scope) {
  if (!pred || typeof pred !== 'object') return false;
  const left = pred.path ? getPath(resolveBinding(pred.source ?? '$prev', scope), pred.path) : resolveBinding(pred.source ?? '$prev', scope);
  const right = resolveBinding(pred.value, scope);
  if (left === undefined || (right === undefined && !['exists','truthy'].includes(pred.op))) return false;
  switch (pred.op) {
    case 'eq': return left === right;
    case 'neq': return left !== right;
    case 'gt': return typeof left === 'number' && typeof right === 'number' && left > right;
    case 'gte': return typeof left === 'number' && typeof right === 'number' && left >= right;
    case 'lt': return typeof left === 'number' && typeof right === 'number' && left < right;
    case 'lte': return typeof left === 'number' && typeof right === 'number' && left <= right;
    case 'exists': return left !== undefined && left !== null;
    case 'truthy': return Boolean(left);
    case 'in': return Array.isArray(right) && right.includes(left);
    default: return false;
  }
}

function collectCallNodes(node, out = [], seen = new WeakSet()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return out;
  seen.add(node);
  if (node.op === 'call') out.push(node);
  if (Array.isArray(node.steps)) node.steps.forEach((s) => collectCallNodes(s, out, seen));
  if (Array.isArray(node.branches)) node.branches.forEach((b) => collectCallNodes(b?.step ?? b, out, seen));
  if (node.then) collectCallNodes(node.then, out, seen);
  if (node.else) collectCallNodes(node.else, out, seen);
  if (node.body) collectCallNodes(node.body, out, seen);
  if (node.step) collectCallNodes(node.step, out, seen);
  if (node.primary) collectCallNodes(node.primary, out, seen);
  if (node.backup) collectCallNodes(node.backup, out, seen);
  if (node.verifier) collectCallNodes(node.verifier, out, seen);
  return out;
}

/**
 * Static contract, version-pinning, and permission-intersection verifier for a Capability Algebra AST.
 */
export function verifyAlgebraGraph(graph, registry, { allowedPermissions = null } = {}) {
  const errors = [];
  const warnings = [];
  const calls = collectCallNodes(graph);
  const pinnedContracts = Object.create(null);
  let permissionIntersection = null;
  const requiredPermissions = new Set();

  for (const call of calls) {
    const cap = registry.get(call.capability);
    if (!cap) {
      errors.push({ code: 'UNKNOWN_CAPABILITY', capability: call.capability, message: `Capability '${call.capability}' not registered.` });
      continue;
    }
    if (!cap.state.installed || !cap.state.enabled) {
      errors.push({ code: 'CAPABILITY_UNAVAILABLE', capability: call.capability, message: `Capability '${call.capability}' is not installed/enabled.` });
      continue;
    }
    if (cap.state.authorized !== true) {
      errors.push({ code: 'CAPABILITY_UNAUTHORIZED', capability: call.capability, message: `Capability '${call.capability}' is not authorized.` });
      continue;
    }
    if (call.pinnedVersion && cap.version !== call.pinnedVersion) {
      errors.push({
        code: 'CONTRACT_VERSION_DRIFT',
        capability: call.capability,
        expected: call.pinnedVersion,
        actual: cap.version,
        message: `Version drift on '${call.capability}': expected ${call.pinnedVersion}, found ${cap.version}.`,
      });
    }
    if (call.pinnedContractHash && cap.contract_hash !== call.pinnedContractHash) {
      errors.push({
        code: 'CONTRACT_HASH_DRIFT',
        capability: call.capability,
        expected: call.pinnedContractHash,
        actual: cap.contract_hash,
        message: `Contract hash drift on '${call.capability}': expected ${call.pinnedContractHash}, found ${cap.contract_hash}.`,
      });
    }
    pinnedContracts[call.capability] = { version: cap.version, contractHash: cap.contract_hash };

    const perms = new Set(cap.permissions ?? []);
    for (const p of perms) {
      requiredPermissions.add(p);
      if (allowedPermissions && !allowedPermissions.has(p)) {
        errors.push({
          code: 'PRIVILEGE_ESCALATION',
          capability: call.capability,
          permission: p,
          message: `Capability '${call.capability}' requires ungranted permission '${p}'.`,
        });
      }
    }
    permissionIntersection = permissionIntersection === null
      ? new Set(perms)
      : new Set([...permissionIntersection].filter((p) => perms.has(p)));
  }

  return {
    ok: errors.length === 0,
    graphHash: sha256Hex(graph),
    callCount: calls.length,
    pinnedContracts,
    requiredPermissions: [...requiredPermissions],
    permissionIntersection: [...(permissionIntersection ?? [])],
    errors,
    warnings,
  };
}

export class CapabilityAlgebraExecutor {
  constructor({ registry, invoker, maxSteps = 200 }) {
    this.registry = registry;
    this.invoker = invoker; // async (capabilityId, args, ctx) => value
    this.maxSteps = maxSteps;
    this.checkpoints = new Map();
  }

  getCheckpoint(id) {
    const cp = this.checkpoints.get(id);
    return cp ? structuredClone(cp) : null;
  }

  async execute(graph, input = {}, { allowedPermissions = null, resumeCheckpointId = null, signal = null } = {}) {
    const verification = verifyAlgebraGraph(graph, this.registry, { allowedPermissions });
    if (!verification.ok) {
      return {
        ok: false,
        stage: 'static_verify',
        code: verification.errors[0]?.code ?? 'ALGEBRA_INVALID',
        errors: verification.errors,
        verification,
      };
    }

    let baseCheckpoint = null;
    if (resumeCheckpointId) {
      baseCheckpoint = this.checkpoints.get(resumeCheckpointId);
      if (baseCheckpoint && (baseCheckpoint.graphHash !== verification.graphHash ||
          baseCheckpoint.pinsHash !== sha256Hex(verification.pinnedContracts))) {
        return {ok:false,stage:'checkpoint',code:'CHECKPOINT_MISMATCH'};
      }
      if (!baseCheckpoint) {
        return {
          ok: false,
          stage: 'checkpoint',
          code: 'CHECKPOINT_NOT_FOUND',
          error: `Checkpoint '${resumeCheckpointId}' not found.`,
        };
      }
    }
    const scope = {
      input: structuredClone(input),
      prev: baseCheckpoint ? structuredClone(baseCheckpoint.prev) : structuredClone(input),
      vars: baseCheckpoint ? structuredClone(baseCheckpoint.vars) : {},
      item: undefined,
    };
    const state = { steps: 0, trace: [], checkpointsCreated: [], pins:verification.pinnedContracts, graphHash:verification.graphHash };

    try {
      const value = await this._evalNode(graph, scope, state, signal);
      return {
        ok: true,
        value,
        vars: scope.vars,
        stepsExecuted: state.steps,
        checkpointsCreated: state.checkpointsCreated,
        trace: state.trace,
        graphHash: verification.graphHash,
      };
    } catch (err) {
      return {
        ok: false,
        stage: 'execute',
        code: err?.gihDiagnostic?.code ?? (err?.path ? err.code : 'ALGEBRA_EXEC_ERROR'),
        error: err instanceof Error ? err.message : String(err),
        stepsExecuted: state.steps,
        checkpointsCreated: state.checkpointsCreated,
        trace: state.trace,
      };
    }
  }

  async _evalNode(node, scope, state, signal) {
    const value = await this._runNode(node, scope, state, signal);
    signal?.throwIfAborted();
    if (this.checkIntermediate) this.checkIntermediate(value);
    return value;
  }

  async _runNode(node, scope, state, signal) {
    if (signal?.aborted) {
      const err = new Error('Algebra execution aborted');
      err.gihDiagnostic = { stage: 'abort', code: 'ABORTED', retryable: false, executed: false };
      throw err;
    }
    if (++state.steps > this.maxSteps) throw new Error(`Algebra step limit (${this.maxSteps}) exceeded`);

    switch (node.op) {
      case 'call': {
        const cap = this.registry.get(node.capability);
        if (!cap || !cap.state.installed || !cap.state.enabled || cap.state.authorized !== true) {
          const err = new Error(`Capability '${node.capability}' unavailable or withdrawn mid-task`);
          err.gihDiagnostic = { stage: 'availability', code: 'TOOL_WITHDRAWN', fieldPath: node.capability, retryable: false, executed: false };
          throw err;
        }
        if (cap.version !== state.pins[node.capability]?.version || (node.pinnedVersion && cap.version !== node.pinnedVersion)) {
          const err = new Error(`Contract version drift on '${node.capability}': expected ${node.pinnedVersion}, got ${cap.version}`);
          err.gihDiagnostic = { stage: 'contract', code: 'CONTRACT_VERSION_DRIFT', fieldPath: node.capability, retryable: false, executed: false };
          throw err;
        }
        if (cap.contract_hash !== state.pins[node.capability]?.contractHash || (node.pinnedContractHash && cap.contract_hash !== node.pinnedContractHash)) {
          const err = new Error(`Contract hash drift on '${node.capability}'`);
          err.gihDiagnostic = { stage: 'contract', code: 'CONTRACT_HASH_DRIFT', fieldPath: node.capability, retryable: false, executed: false };
          throw err;
        }
        const args = node.bind ? resolveBinding(node.bind, scope) : { input: scope.prev };
        const raw = await this.invoker(node.capability, args, { signal });
        if (raw?.ok === false) throw new Error('Member returned ok=false');
        const out = node.project ? projectFields(raw, node.project) : raw;
        if (node.saveAs) scope.vars[node.saveAs] = structuredClone(out);
        scope.prev = out;
        state.trace.push({ op: 'call', capability: node.capability, ok: true });
        return out;
      }

      case 'serial': {
        let out = scope.prev;
        for (const step of node.steps ?? []) {
          out = await this._evalNode(step, scope, state, signal);
          scope.prev = out;
        }
        if (node.saveAs) scope.vars[node.saveAs] = structuredClone(out);
        return out;
      }

      case 'parallel': {
        const branches = node.branches ?? [];
        const results = await Promise.all(
          branches.map(async (b) => {
            const branchScope = {
              input: scope.input,
              prev: structuredClone(scope.prev),
              vars: structuredClone(scope.vars),
              item: scope.item,
            };
            const val = await this._evalNode(b.step ?? b, branchScope, state, signal);
            return [b.id ?? null, val];
          })
        );
        const keyed = branches.every((b) => Boolean(b.id));
        const out = keyed ? Object.fromEntries(results) : results.map(([, v]) => v);
        if (node.saveAs) scope.vars[node.saveAs] = structuredClone(out);
        scope.prev = out;
        return out;
      }

      case 'branch': {
        const cond = evaluatePredicate(node.when, scope);
        const chosen = cond ? node.then : node.else;
        if (!chosen) return scope.prev;
        const out = await this._evalNode(chosen, scope, state, signal);
        scope.prev = out;
        return out;
      }

      case 'loop': {
        const rawIter = node.maxIterations ?? 10;
        if (!Number.isInteger(rawIter) || rawIter < 1) {
          throw new TypeError(`Algebra loop maxIterations must be a positive integer, got ${String(rawIter)}`);
        }
        const maxIter = Math.min(rawIter, MAX_LOOP_ITERATIONS);
        let out = scope.prev;
        for (let i = 0; i < maxIter; i++) {
          scope.vars.__iteration = i;
          out = await this._evalNode(node.body, scope, state, signal);
          scope.prev = out;
          if (node.until && evaluatePredicate(node.until, scope)) break;
        }
        return out;
      }

      case 'map': {
        const source = resolveBinding(node.source ?? '$prev', scope);
        if (!Array.isArray(source)) throw new TypeError('map requires an array source');
        if (source.length > MAX_MAP_ITEMS) throw new RangeError(`map array exceeds ${MAX_MAP_ITEMS}`);
        const out = [];
        for (const item of source) {
          const itemScope = { ...scope, item, prev: item };
          out.push(await this._evalNode(node.body, itemScope, state, signal));
        }
        if (node.saveAs) scope.vars[node.saveAs] = structuredClone(out);
        scope.prev = out;
        return out;
      }

      case 'filter': {
        const source = resolveBinding(node.source ?? '$prev', scope);
        if (!Array.isArray(source)) throw new TypeError('filter requires an array source');
        const out = source.filter((item) => evaluatePredicate(node.when, { ...scope, item, prev: item }));
        if (node.saveAs) scope.vars[node.saveAs] = structuredClone(out);
        scope.prev = out;
        return out;
      }

      case 'aggregate': {
        const source = resolveBinding(node.source ?? '$prev', scope);
        if (!Array.isArray(source)) throw new TypeError('aggregate requires an array source');
        const field = node.field;
        const vals = field ? source.map((x) => getPath(x, field)) : source;
        if (['sum','min','max'].includes(node.reducer) && !vals.every(Number.isFinite)) {
          throw new TypeError('Numeric reduction needs finite numbers for every record');
        }
        let out;
        switch (node.reducer) {
          case 'count': out = vals.length; break;
          case 'sum':
            out = vals.reduce((a,b)=>a+b,0);
            if (!Number.isFinite(out)) throw new RangeError('Sum overflow');
            break;
          case 'min': {
            out = vals.length === 0 ? null : vals.reduce((m, v) => { const n = Number(v); return n < m ? n : m; }, Number(vals[0]));
            break;
          }
          case 'max': {
            out = vals.length === 0 ? null : vals.reduce((m, v) => { const n = Number(v); return n > m ? n : m; }, Number(vals[0]));
            break;
          }
          case 'concat': out = vals.flat(); break;
          case 'group_by': {
            out = Object.create(null);
            for (const item of source) {
              const k = String(getPath(item, field));
              (out[k] ??= []).push(item);
            }
            break;
          }
          default: throw new Error(`Unsupported aggregate reducer '${node.reducer}'`);
        }
        if (node.saveAs) scope.vars[node.saveAs] = structuredClone(out);
        scope.prev = out;
        return out;
      }

      case 'project': {
        const src = resolveBinding(node.source ?? '$prev', scope);
        const out = projectFields(src, node.fields);
        if (node.saveAs) scope.vars[node.saveAs] = structuredClone(out);
        scope.prev = out;
        return out;
      }

      case 'verify': {
        if (!node.verifier && !node.assert) {
          const err = new TypeError('verify requires an assertion or verifier');
          err.gihDiagnostic = { code:'MISSING_VERIFICATION', executed:false };
          throw err;
        }
        const candidate = await this._evalNode(node.step, scope, state, signal);
        let verified = true;
        let verificationDetail = null;
        if (node.verifier) {
          const vScope = { ...scope, prev: candidate };
          verificationDetail = await this._evalNode(node.verifier, vScope, state, signal);
          verified = node.assert ? evaluatePredicate(node.assert, { ...scope, prev: verificationDetail }) : (verificationDetail === true || verificationDetail?.ok === true || verificationDetail?.verified === true);
        } else if (node.assert) {
          verified = evaluatePredicate(node.assert, { ...scope, prev: candidate });
        }
        const out = { verified, method: node.assert ? 'assertion' : 'verifier', value: candidate, verification: verificationDetail };
        if (!verified && node.failOnUnverified) {
          const err = new Error('Verification failed');
          err.gihDiagnostic = { stage: 'verify', code: 'VERIFICATION_FAILED', retryable: false, executed: true };
          throw err;
        }
        scope.prev = out;
        return out;
      }

      case 'fallback': {
        try {
          return await this._evalNode(node.primary, scope, state, signal);
        } catch (err) {
          if (signal?.aborted) throw err;
          state.trace.push({ op: 'fallback_triggered', reason: err instanceof Error ? err.message : String(err) });
          return this._evalNode(node.backup, scope, state, signal);
        }
      }

      case 'retry': {
        const rawAttempts = Number(node.maxAttempts ?? 2);
        const maxAttempts = Math.max(1, Math.min(Number.isFinite(rawAttempts) ? Math.floor(rawAttempts) : 2, MAX_RETRY_ATTEMPTS));
        let lastErr;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            return await this._evalNode(node.step, scope, state, signal);
          } catch (err) {
            lastErr = err;
            if (signal?.aborted || (node.retryableOnly && err?.gihDiagnostic?.retryable === false)) throw err;
            state.trace.push({ op: 'retry', attempt, error: err instanceof Error ? err.message : String(err) });
          }
        }
        throw lastErr;
      }

      case 'timeout': {
        const ms = Number(node.timeoutMs ?? 2000);
        if (!Number.isFinite(ms) || ms <= 0) {
          throw new TypeError(`Algebra timeoutMs must be a positive finite number, got ${String(node.timeoutMs)}`);
        }
        let timer;
        const innerController = new AbortController();
        const onParentAbort = () => innerController.abort(signal?.reason);
        if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
        const branchScope = {
          input: scope.input,
          prev: scope.prev,
          item: scope.item,
          vars: structuredClone(scope.vars),
        };
        const branchState = {
          ...state,
          trace: [],
          checkpointsCreated: [],
        };
        try {
          const result = await Promise.race([
            this._evalNode(node.step, branchScope, branchState, innerController.signal),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                innerController.abort();
                const err = new Error(`Algebra node timed out after ${ms}ms`);
                err.gihDiagnostic = { stage: 'timeout', code: 'TIMEOUT', retryable: true, executed: true };
                reject(err);
              }, ms);
            }),
          ]);
          state.steps = branchState.steps;
          state.trace.push(...branchState.trace);
          state.checkpointsCreated.push(...branchState.checkpointsCreated);
          scope.prev = branchScope.prev;
          scope.vars = branchScope.vars;
          return result;
        } finally {
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onParentAbort);
        }
      }

      case 'checkpoint': {
        const out = node.step ? await this._evalNode(node.step, scope, state, signal) : scope.prev;
        const cpId = node.id || `cp_${this.checkpoints.size + 1}`;
        this.checkpoints.set(cpId, {
          id: cpId,
          graphHash: state.graphHash, pinsHash:sha256Hex(state.pins),
          ts: new Date().toISOString(),
          prev: structuredClone(out),
          vars: structuredClone(scope.vars),
        });
        state.checkpointsCreated.push(cpId);
        return out;
      }

      default:
        throw new Error(`Unknown capability algebra op '${node.op}'`);
    }
  }
}

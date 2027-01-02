/**
 * Falsifiable Experience & Execution-Trace Store (WP5 / Section 7, GIH-DSH v3.1).
 *
 * Strict four-layer epistemic separation:
 *   1. Factual execution traces (host-emitted trace_id, version, contract_hash, executed, execution_ok, business_ok)
 *   2. Observations (self_report — never masquerades as host observation)
 *   3. Falsifiable hypotheses (unverified_hypothesis | verified | refuted | superseded)
 *      with orthogonal applicability flags ({ stale, evidence_missing, expired }) and disputed challenges
 *   4. Scoped verifications (independent_checker or human_confirmation bound to target trace + assertion)
 *
 * Bounded capacity, TTL expiration, atomic revision/supersede, and idempotent forgetting
 * with full cache/index/reverse-reference cleanup.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { canonicalize } from './canonicalize.js';
import { isDeepStrictEqual } from 'node:util';
import { BM25Index } from './bm25.js';
import { decodeCursor, deepFreeze, encodeCursor, makeId } from './shared.js';

export const EXPERIENCE_STATUSES = Object.freeze([
  'unverified_hypothesis',
  'verified',
  'refuted',
  'superseded',
]);

const ALLOWED_CLAIM_OPERATORS = Object.freeze([
  'eq', 'neq', 'gte', 'gt', 'lte', 'lt', 'includes', 'length_eq', 'length_gte',
]);

function normalizeClaimSpec(raw) {
  if (raw == null) return { ok: true, spec: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'claimSpec must be a plain object.' };
  }
  const rawField = raw.field !== undefined ? raw.field : raw.metric;
  const field = rawField == null ? null : typeof rawField === 'string' && rawField.trim() ? rawField.trim() : undefined;
  if (field === undefined) {
    return { ok: false, error: 'claimSpec.field/metric must be a non-empty string or null.' };
  }
  if (!ALLOWED_CLAIM_OPERATORS.includes(raw.operator)) {
    return { ok: false, error: `claimSpec.operator must be one of: ${ALLOWED_CLAIM_OPERATORS.join(', ')}.` };
  }
  if (raw.expected === undefined) {
    return { ok: false, error: 'claimSpec.expected is required.' };
  }
  const applicability =
    typeof raw.applicability === 'string' && raw.applicability.trim() ? raw.applicability.trim() : null;
  const scopeKind =
    raw.scopeKind === 'class' || (raw.applicabilityDomain != null && raw.scopeKind !== 'sample')
      ? 'class'
      : 'sample';
  const claimKind =
    raw.claimKind === 'availability' || ['ok', 'execution_ok', 'business_ok'].includes(field)
      ? 'availability'
      : 'metric';
  const applicabilityDomain =
    raw.applicabilityDomain != null ? structuredClone(raw.applicabilityDomain) : null;
  return {
    ok: true,
    spec: {
      field,
      operator: raw.operator,
      expected: structuredClone(raw.expected),
      applicability,
      scopeKind,
      claimKind,
      ...(applicabilityDomain != null ? { applicabilityDomain } : {}),
    },
  };
}

function normalizeFlags(flags = {}) {
  return {
    stale: Boolean(flags?.stale),
    evidence_missing: Boolean(flags?.evidence_missing),
    expired: Boolean(flags?.expired),
  };
}

function getValueAtPath(obj, pathStr) {
  if (obj == null || typeof pathStr !== 'string' || !pathStr.trim()) return { found: false, value: undefined };
  const parts = pathStr.trim().split('.').filter(Boolean);
  let cur = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) {
      return { found: false, value: undefined };
    }
    cur = cur[part];
  }
  return { found: true, value: cur };
}

function resolveInputTarget(inputFacts, pathStr = null) {
  if (inputFacts === undefined || inputFacts === null) return { found: false, value: undefined };
  if (pathStr) {
    const direct = getValueAtPath(inputFacts, pathStr);
    if (direct.found) return direct;
    if (typeof inputFacts === 'object' && inputFacts.input && typeof inputFacts.input === 'object') {
      const nested = getValueAtPath(inputFacts.input, pathStr);
      if (nested.found) return nested;
    }
    return { found: false, value: undefined };
  }
  if (typeof inputFacts === 'string') return { found: true, value: inputFacts };
  if (typeof inputFacts === 'object') {
    if (typeof inputFacts.input === 'string') return { found: true, value: inputFacts.input };
    if (inputFacts.input && typeof inputFacts.input === 'object' && typeof inputFacts.input.text === 'string') {
      return { found: true, value: inputFacts.input.text };
    }
    if (typeof inputFacts.text === 'string') return { found: true, value: inputFacts.text };
  }
  return { found: false, value: undefined };
}

const ALLOWED_DOMAIN_PREDICATE_KEYS = new Set([
  'predicates',
  'path',
  'field',
  'textContains',
  'textNotContains',
  'minLength',
  'maxLength',
  'requiredKeys',
  'hasKeys',
  'operator',
  'value',
  'expected',
]);

const ALLOWED_DOMAIN_OPERATORS = new Set([
  'eq', 'neq', 'gte', 'gt', 'lte', 'lt', 'includes', 'in', 'not_in', 'length_eq', 'length_gte',
]);

export function validateApplicabilityDomain(pred) {
  if (!pred || typeof pred !== 'object' || Array.isArray(pred)) {
    return { valid: false, reason: 'invalid_applicability_domain_predicate', unknownKeys: [] };
  }
  const keys = Object.keys(pred);
  if (keys.length === 0) {
    return { valid: false, reason: 'empty_applicability_domain_predicate', unknownKeys: [] };
  }
  const unknownKeys = keys.filter((k) => !ALLOWED_DOMAIN_PREDICATE_KEYS.has(k));
  if (unknownKeys.length > 0) {
    return {
      valid: false,
      reason: `unrecognized_applicability_domain_keys:${unknownKeys.join(',')}`,
      unknownKeys,
    };
  }
  if (Object.hasOwn(pred, 'predicates')) {
    if (!Array.isArray(pred.predicates) || pred.predicates.length === 0) {
      return { valid: false, reason: 'empty_applicability_domain_predicates', unknownKeys: [] };
    }
    if (keys.length > 1) {
      return { valid: false, reason: 'ambiguous_mixed_predicates_and_leaf_keys', unknownKeys: [] };
    }
    for (const sub of pred.predicates) {
      const subRes = validateApplicabilityDomain(sub);
      if (!subRes.valid) return subRes;
    }
    return { valid: true, reason: 'valid', unknownKeys: [] };
  }
  let hasCheckable = false;
  if (Object.hasOwn(pred, 'textContains')) {
    if (typeof pred.textContains !== 'string') return { valid: false, reason: 'invalid_type:textContains', unknownKeys: [] };
    hasCheckable = true;
  }
  if (Object.hasOwn(pred, 'textNotContains')) {
    if (typeof pred.textNotContains !== 'string') return { valid: false, reason: 'invalid_type:textNotContains', unknownKeys: [] };
    hasCheckable = true;
  }
  if (Object.hasOwn(pred, 'minLength')) {
    if (typeof pred.minLength !== 'number' || !Number.isFinite(pred.minLength)) return { valid: false, reason: 'invalid_type:minLength', unknownKeys: [] };
    hasCheckable = true;
  }
  if (Object.hasOwn(pred, 'maxLength')) {
    if (typeof pred.maxLength !== 'number' || !Number.isFinite(pred.maxLength)) return { valid: false, reason: 'invalid_type:maxLength', unknownKeys: [] };
    hasCheckable = true;
  }
  if (Object.hasOwn(pred, 'requiredKeys')) {
    if (!Array.isArray(pred.requiredKeys) || !pred.requiredKeys.every((k) => typeof k === 'string')) {
      return { valid: false, reason: 'invalid_type:requiredKeys', unknownKeys: [] };
    }
    hasCheckable = true;
  }
  if (Object.hasOwn(pred, 'hasKeys')) {
    if (!Array.isArray(pred.hasKeys) || !pred.hasKeys.every((k) => typeof k === 'string')) {
      return { valid: false, reason: 'invalid_type:hasKeys', unknownKeys: [] };
    }
    hasCheckable = true;
  }
  if (Object.hasOwn(pred, 'operator')) {
    if (typeof pred.operator !== 'string' || !ALLOWED_DOMAIN_OPERATORS.has(pred.operator)) {
      return { valid: false, reason: `unsupported_domain_operator:${String(pred.operator)}`, unknownKeys: [] };
    }
    if (pred.value === undefined && pred.expected === undefined) {
      return { valid: false, reason: 'missing_expected_value_for_operator', unknownKeys: [] };
    }
    hasCheckable = true;
  }
  if (!hasCheckable) {
    return { valid: false, reason: 'no_checkable_applicability_domain_predicate', unknownKeys: [] };
  }
  return { valid: true, reason: 'valid', unknownKeys: [] };
}

function evaluateSingleDomainPredicate(inputFacts, pred) {
  const validation = validateApplicabilityDomain(pred);
  if (!validation.valid) {
    return { status: 'unverifiable', reason: validation.reason, unknownKeys: validation.unknownKeys };
  }
  if (Array.isArray(pred.predicates)) {
    if (pred.predicates.length === 0) {
      return { status: 'unverifiable', reason: 'empty_applicability_domain_predicates' };
    }
    let anyUnverifiable = null;
    for (const sub of pred.predicates) {
      const r = evaluateSingleDomainPredicate(inputFacts, sub);
      if (r.status === 'out_of_domain') return r;
      if (r.status === 'unverifiable' && !anyUnverifiable) anyUnverifiable = r;
    }
    return anyUnverifiable ?? { status: 'in_domain', reason: 'all_predicates_satisfied' };
  }

  let checkedAny = false;
  const pathStr = typeof pred.path === 'string' ? pred.path : typeof pred.field === 'string' ? pred.field : null;

  if (typeof pred.textContains === 'string') {
    checkedAny = true;
    const target = resolveInputTarget(inputFacts, pathStr);
    if (!target.found || typeof target.value !== 'string') {
      return { status: 'unverifiable', reason: 'missing_text_input_for_textContains' };
    }
    if (!target.value.includes(pred.textContains)) {
      return { status: 'out_of_domain', reason: 'textContains_not_matched' };
    }
  }

  if (typeof pred.textNotContains === 'string') {
    checkedAny = true;
    const target = resolveInputTarget(inputFacts, pathStr);
    if (!target.found || typeof target.value !== 'string') {
      return { status: 'unverifiable', reason: 'missing_text_input_for_textNotContains' };
    }
    if (target.value.includes(pred.textNotContains)) {
      return { status: 'out_of_domain', reason: 'textNotContains_violated' };
    }
  }

  if (typeof pred.minLength === 'number') {
    checkedAny = true;
    const target = resolveInputTarget(inputFacts, pathStr);
    if (!target.found || (typeof target.value !== 'string' && !Array.isArray(target.value))) {
      return { status: 'unverifiable', reason: 'missing_length_target_for_minLength' };
    }
    if (target.value.length < pred.minLength) {
      return { status: 'out_of_domain', reason: 'minLength_not_matched' };
    }
  }

  if (typeof pred.maxLength === 'number') {
    checkedAny = true;
    const target = resolveInputTarget(inputFacts, pathStr);
    if (!target.found || (typeof target.value !== 'string' && !Array.isArray(target.value))) {
      return { status: 'unverifiable', reason: 'missing_length_target_for_maxLength' };
    }
    if (target.value.length > pred.maxLength) {
      return { status: 'out_of_domain', reason: 'maxLength_not_matched' };
    }
  }

  const reqKeys = Array.isArray(pred.requiredKeys) ? pred.requiredKeys : Array.isArray(pred.hasKeys) ? pred.hasKeys : null;
  if (reqKeys) {
    checkedAny = true;
    const container = pathStr
      ? resolveInputTarget(inputFacts, pathStr).value
      : (inputFacts && typeof inputFacts === 'object' && inputFacts.input && typeof inputFacts.input === 'object' ? inputFacts.input : inputFacts);
    if (!container || typeof container !== 'object' || Array.isArray(container)) {
      return { status: 'unverifiable', reason: 'missing_object_input_for_requiredKeys' };
    }
    for (const k of reqKeys) {
      if (!Object.hasOwn(container, k)) {
        return { status: 'out_of_domain', reason: `missing_required_key:${k}` };
      }
    }
  }

  if (typeof pred.operator === 'string') {
    checkedAny = true;
    const expected = pred.value !== undefined ? pred.value : pred.expected;
    const target = resolveInputTarget(inputFacts, pathStr);
    if (!target.found) {
      return { status: 'unverifiable', reason: `missing_input_path:${pathStr ?? '$root'}` };
    }
    const actual = target.value;
    let ok = false;
    switch (pred.operator) {
      case 'eq': ok = isDeepStrictEqual(actual, expected); break;
      case 'neq': ok = !isDeepStrictEqual(actual, expected); break;
      case 'gte': ok = typeof actual === 'number' && typeof expected === 'number' && actual >= expected; break;
      case 'gt': ok = typeof actual === 'number' && typeof expected === 'number' && actual > expected; break;
      case 'lte': ok = typeof actual === 'number' && typeof expected === 'number' && actual <= expected; break;
      case 'lt': ok = typeof actual === 'number' && typeof expected === 'number' && actual < expected; break;
      case 'includes': ok = (typeof actual === 'string' && typeof expected === 'string' && actual.includes(expected)) || (Array.isArray(actual) && actual.includes(expected)); break;
      case 'in': ok = Array.isArray(expected) && expected.some((v) => isDeepStrictEqual(v, actual)); break;
      case 'not_in': ok = Array.isArray(expected) && !expected.some((v) => isDeepStrictEqual(v, actual)); break;
      case 'length_eq': ok = (typeof actual === 'string' || Array.isArray(actual)) && actual.length === expected; break;
      case 'length_gte': ok = (typeof actual === 'string' || Array.isArray(actual)) && actual.length >= expected; break;
      default:
        return { status: 'unverifiable', reason: `unsupported_domain_operator:${pred.operator}` };
    }
    if (!ok) {
      return { status: 'out_of_domain', reason: `domain_predicate_not_matched:${pred.operator}` };
    }
  }

  if (!checkedAny) {
    return { status: 'unverifiable', reason: 'no_checkable_applicability_domain_predicate' };
  }
  return { status: 'in_domain', reason: 'applicability_domain_satisfied' };
}

export class ExperienceStore {
  constructor({
    storagePath = null,
    maxTraces = 500,
    maxExperiences = 200,
    ttlMs = 0,
    namespace = null,
    allowPersistence = false,
  } = {}) {
    this.storagePath = storagePath;
    this.namespace = namespace;
    this.allowPersistence = Boolean(allowPersistence || storagePath);
    this.maxTraces = Number.isInteger(maxTraces) && maxTraces > 0 ? maxTraces : 500;
    this.maxExperiences = Number.isInteger(maxExperiences) && maxExperiences > 0 ? maxExperiences : 200;
    this.ttlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 0;

    this._traceMap = new Map();
    this._traceInputFacts = new Map();
    this.experiences = new Map();
    this.forgottenIds = new Set();
    this.learningCache = new Map();
    this.index = new BM25Index();
    this._indexDirty = false;
    this._diskRevision = 0;

    if (this.storagePath && existsSync(this.storagePath)) {
      this._loadFromDisk();
    }
  }

  get traces() {
    return [...this._traceMap.values()];
  }

  get hypotheses() {
    return this.experiences;
  }

  _loadFromDisk() {
    const raw = JSON.parse(readFileSync(this.storagePath, 'utf8'));
    this._diskRevision = Number.isInteger(raw.diskRevision) ? raw.diskRevision : 0;
    for (const t of raw.traces ?? []) {
      if (t?.trace_id) this._traceMap.set(t.trace_id, deepFreeze(t));
    }
    for (const e of raw.experiences ?? []) {
      const eid = e?.id || e?.experience_id;
      if (!eid) continue;
      // Normalize legacy persisted records honestly
      const normalized = {
        ...e,
        id: eid,
        experience_id: eid,
        revision: Number.isInteger(e.revision) ? e.revision : 1,
        applicabilityFlags: normalizeFlags(e.applicabilityFlags),
        disputed: Boolean(e.disputed),
        challenges: Array.isArray(e.challenges) ? e.challenges : [],
        counterexamples: Array.isArray(e.counterexamples) ? e.counterexamples : [],
        verification: e.verification ?? null,
        claimSpec: e.claimSpec ?? null,
      };
      if (normalized.status === 'verified' && !this._isValidVerificationObject(normalized.verification)) {
        normalized.legacyUnverifiedOrigin = true;
      }
      normalized.interpretation = {
        status: normalized.status,
        description: normalized.interpretationDescription ?? '',
      };
      this.experiences.set(eid, normalized);
    }
    this._enforceTraceCapacity();
    this._enforceExperienceCapacity();
    this._refreshEvidenceFlags();
    this._rebuildIndex();
  }

  _saveToDisk() {
    if (!this.storagePath) return;
    mkdirSync(dirname(this.storagePath), { recursive: true });
    this._diskRevision += 1;
    // Sanitize: persist only minimal structured summaries, never raw payloads.
    const sanitizedTraces = [...this._traceMap.values()].map((t) => ({
      trace_id: t.trace_id,
      parent_trace_id: t.parent_trace_id ?? null,
      ts: t.ts,
      capability: t.capability,
      contract_hash: t.contract_hash ?? null,
      ok: t.ok ?? null,
      delivered: t.delivered,
      executed: t.executed,
      execution_ok: t.execution_ok,
      business_ok: t.business_ok,
      inputDigest: t.inputDigest ?? null,
      resultSummary: t.resultSummary ?? null,
      error: t.error ?? null,
      errorCode: t.errorCode ?? null,
      fieldPath: t.fieldPath ?? null,
      dryRunOnly: Boolean(t.dryRunOnly),
    }));
    const payload = {
      schemaVersion: 2,
      namespace: this.namespace,
      diskRevision: this._diskRevision,
      updatedAt: new Date().toISOString(),
      traces: sanitizedTraces,
      experiences: [...this.experiences.values()],
    };
    const tmpPath = `${this.storagePath}.tmp.${process.pid}.${randomBytes(3).toString('hex')}`;
    writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    renameSync(tmpPath, this.storagePath);
  }

  _invalidateDerivedCaches(capabilityId = null) {
    if (capabilityId) {
      this.learningCache.delete(capabilityId);
    } else {
      this.learningCache.clear();
    }
  }

  _rebuildIndex() {
    this.index.clear();
    for (const exp of this.experiences.values()) {
      this.index.addDocument(
        exp.id,
        [
          { text: exp.capability?.id ?? '', weight: 3 },
          { text: exp.taskContext ?? '', weight: 2 },
          { text: exp.actionDescription ?? '', weight: 1.5 },
          { text: exp.observedResultDescription ?? '', weight: 1.5 },
          { text: exp.interpretationDescription ?? '', weight: 2 },
          { text: (exp.applicabilityConditions ?? []).join(' '), weight: 1.5 },
        ],
        exp
      );
    }
    this.index.build();
    this._indexDirty = false;
  }

  _ensureIndex() {
    if (this._indexDirty) this._rebuildIndex();
  }

  _checkRevision(exp, id, expectedRevision) {
    if (expectedRevision != null && exp.revision !== expectedRevision) {
      return {
        ok: false,
        code: 'REVISION_CONFLICT',
        expectedRevision,
        actualRevision: exp.revision,
        error: `Revision conflict on '${id}': expected ${expectedRevision}, actual ${exp.revision}.`,
      };
    }
    return null;
  }

  _isExpired(exp, now = Date.now()) {
    if (!this.ttlMs && !exp.expiresAt) return false;
    if (exp.expiresAt) return Date.parse(exp.expiresAt) <= now;
    if (this.ttlMs && exp.createdAt) return Date.parse(exp.createdAt) + this.ttlMs <= now;
    return false;
  }

  _refreshApplicabilityFlags(now = Date.now()) {
    let changed = false;
    for (const exp of this.experiences.values()) {
      const flags = normalizeFlags(exp.applicabilityFlags);
      const expired = this._isExpired(exp, now);
      if (expired && !flags.expired) {
        flags.expired = true;
        changed = true;
      }
      const traceIds = [
        ...(exp.evidence?.traceIds ?? []),
        ...(exp.verification?.targetTraceId ? [exp.verification.targetTraceId] : []),
        ...(exp.counterexamples ?? []).map((c) => c.traceId).filter(Boolean),
      ];
      const missing = traceIds.length > 0 && traceIds.some((tid) => !this._traceMap.has(tid));
      if (missing !== flags.evidence_missing) {
        flags.evidence_missing = missing;
        changed = true;
      }
      exp.applicabilityFlags = flags;
    }
    return changed;
  }

  _refreshEvidenceFlags() {
    return this._refreshApplicabilityFlags(Date.now());
  }

  _enforceTraceCapacity() {
    if (this._traceMap.size <= this.maxTraces) return;
    const referenced = new Set();
    for (const exp of this.experiences.values()) {
      for (const tid of exp.evidence?.traceIds ?? []) referenced.add(tid);
      if (exp.verification?.targetTraceId) referenced.add(exp.verification.targetTraceId);
      for (const ce of exp.counterexamples ?? []) {
        if (ce.traceId) referenced.add(ce.traceId);
      }
    }

    // Prefer evicting unreferenced oldest traces first.
    for (const tid of [...this._traceMap.keys()]) {
      if (this._traceMap.size <= this.maxTraces) break;
      if (!referenced.has(tid)) {
        this._traceMap.delete(tid);
        this._traceInputFacts.delete(tid);
      }
    }
    // If still over capacity, evict oldest traces and flip evidence_missing on linked experiences.
    for (const tid of [...this._traceMap.keys()]) {
      if (this._traceMap.size <= this.maxTraces) break;
      this._traceMap.delete(tid);
      this._traceInputFacts.delete(tid);
    }
    this._refreshEvidenceFlags();
  }

  _enforceExperienceCapacity() {
    if (this.experiences.size <= this.maxExperiences) return;
    this._refreshApplicabilityFlags();
    // Prefer evicting expired/superseded/refuted entries first.
    const candidates = [...this.experiences.values()].sort((a, b) => {
      const prio = (e) =>
        (e.applicabilityFlags?.expired ? 0 : 1) * 10 +
        (e.status === 'superseded' ? 0 : e.status === 'refuted' ? 1 : 2);
      return prio(a) - prio(b) || Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0);
    });
    for (const exp of candidates) {
      if (this.experiences.size <= this.maxExperiences) break;
      this.experiences.delete(exp.id);
      this._scrubReverseLinks(exp.id, 'linked_experience_evicted');
      this._indexDirty = true;
    }
  }

  _scrubReverseLinks(removedId, note = 'linked_experience_forgotten') {
    const cleared = [];
    for (const other of this.experiences.values()) {
      let touched = false;
      if (other.supersededBy === removedId) {
        other.supersededBy = null;
        touched = true;
      }
      if (other.supersedesId === removedId) {
        other.supersedesId = null;
        touched = true;
      }
      if (Array.isArray(other.history)) {
        for (let i = 0; i < other.history.length; i += 1) {
          const h = other.history[i];
          if (h?.supersededBy === removedId || h?.supersedesId === removedId) {
            other.history[i] = { ts: h.ts, action: h.action, note };
            touched = true;
          }
        }
      }
      if (touched) cleared.push(other.id);
    }
    return cleared;
  }

  _isValidVerificationObject(v) {
    if (!v || typeof v !== 'object') return false;
    if (!['independent_checker', 'human_confirmation'].includes(v.checkerType)) return false;
    if (v.checkResult !== 'passed') return false;
    if (typeof v.assertion !== 'string' || !v.assertion.trim()) return false;
    if (typeof v.targetTraceId !== 'string' || !v.targetTraceId.trim()) return false;
    return true;
  }

  /**
   * Mark experiences whose contract_hash or version no longer matches current capability as stale.
   * Preserves base status (does NOT auto-refute conclusions valid under prior contracts).
   */
  markStaleForSource(sourceId) {
    if (typeof sourceId !== 'string' || !sourceId.trim()) return 0;
    const target = sourceId.trim();
    let touched = 0;
    for (const exp of this.experiences.values()) {
      const refs = exp.evidence?.sourceIds;
      if (Array.isArray(refs) && refs.includes(target)) {
        exp.applicabilityFlags = normalizeFlags({ ...exp.applicabilityFlags, stale: true });
        exp.revision = (exp.revision ?? 1) + 1;
        exp.updatedAt = new Date().toISOString();
        exp.history.push({ ts: exp.updatedAt, action: 'source_forgotten_marked_stale', sourceId: target });
        touched += 1;
      }
    }
    if (touched > 0) {
      this._indexDirty = true;
      this._saveToDisk();
    }
    return touched;
  }

  markStaleForContract(capabilityId, currentContractHash, currentVersion = null) {
    const affected = [];
    for (const exp of this.experiences.values()) {
      if (exp.capability?.id !== capabilityId) continue;
      const hashDiffers =
        currentContractHash != null &&
        exp.contract_hash != null &&
        exp.contract_hash !== currentContractHash;
      const versionDiffers =
        currentVersion != null &&
        exp.capability?.version != null &&
        exp.capability.version !== currentVersion;
      if (hashDiffers || versionDiffers) {
        exp.applicabilityFlags = {
          ...normalizeFlags(exp.applicabilityFlags),
          stale: true,
        };
        exp.staleReason = 'contract_or_version_changed';
        affected.push(exp.id);
      }
    }
    if (affected.length) {
      this._invalidateDerivedCaches(capabilityId);
      this._saveToDisk();
    }
    return affected;
  }

  getRecentTraces(capabilityId, limit = 5) {
    const cap = Math.max(1, Math.min(20, Math.trunc(limit)));
    const out = [];
    for (const t of this._traceMap.values()) {
      if (!capabilityId || t.capability?.id === capabilityId) {
        out.push(t);
      }
    }
    return out.slice(-cap);
  }

  recordTrace({
    capabilityId,
    capabilityVersion = undefined,
    version = undefined,
    contractHash = null,
    parentTraceId = null,
    action = null,
    observedResult = null,
    delivered = true,
    executed = true,
    executionOk = undefined,
    ok = undefined,
    businessOk = 'unknown',
    error = null,
    code = null,
    errorCode = null,
    stage = null,
    stepIndex = null,
    proposalHash = null,
    fieldPath = null,
    durationMs = 0,
    dryRunOnly = false,
    args = undefined,
    inputDigest = null,
    argsSummary = null,
    resultSummary = null,
  }) {
    const resolvedVersion = capabilityVersion ?? version ?? 'unknown';
    const resolvedExecOk = executionOk !== undefined ? Boolean(executionOk) : ok !== undefined ? Boolean(ok) : true;
    const resolvedOverallOk = ok !== undefined ? Boolean(ok) : resolvedExecOk;
    const trace_id = makeId('tr');
    const trace = deepFreeze({
      trace_id,
      parent_trace_id: parentTraceId,
      ts: new Date().toISOString(),
      capability: { id: capabilityId, version: resolvedVersion },
      contract_hash: contractHash,
      ...(action != null ? { action: String(action) } : {}),
      ...(observedResult != null ? { observedResult: typeof observedResult === 'string' ? observedResult : JSON.stringify(observedResult), observed_result: typeof observedResult === 'string' ? observedResult : JSON.stringify(observedResult), observedValue: observedResult } : {}),
      delivered: Boolean(delivered),
      executed: Boolean(executed),
      ok: resolvedOverallOk,
      execution_ok: resolvedExecOk,
      // Never auto-promote 'unknown' to true just because a tool returned without throwing.
      business_ok:
        businessOk === true || businessOk === false || businessOk === 'unknown'
          ? businessOk
          : 'unknown',
      error: error ? String(error) : null,
      code: code ?? errorCode ?? null,
      errorCode: errorCode ?? code ?? null,
      stage: stage ?? null,
      stepIndex: stepIndex ?? null,
      ...(proposalHash ? { proposalHash } : {}),
      fieldPath: fieldPath ?? null,
      durationMs: Math.round(durationMs),
      dryRunOnly: Boolean(dryRunOnly),
      ...(inputDigest != null
        ? { inputDigest: String(inputDigest) }
        : args !== undefined && args !== null
          ? { inputDigest: createHash('sha256').update(JSON.stringify(canonicalize(args))).digest('hex').slice(0, 24) }
          : {}),
      ...(argsSummary ? { argsSummary } : {}),
      ...(resultSummary ? { resultSummary } : {}),
    });
    this._traceMap.set(trace_id, trace);
    if (args !== undefined && args !== null) {
      try {
        this._traceInputFacts.set(trace_id, structuredClone(args));
      } catch {
        // Ignore uncloneable inputs; domain predicate will honestly report unverifiable.
      }
    }
    this._enforceTraceCapacity();
    this._invalidateDerivedCaches(capabilityId);
    this._saveToDisk();
    return trace;
  }

  recordExperience({
    taskContext,
    capabilityId,
    actionDescription,
    observedResultDescription = undefined,
    interpretationDescription = undefined,
    description = undefined,
    traceIds = [],
    sourceIds = [],
    applicabilityConditions = [],
    claimSpec = null,
    structuredClaim = null,
    supersedesId = null,
    expectedRevision = null,
    expiresAt = null,
  }) {
    const resolvedInterpretation = interpretationDescription ?? description;
    const resolvedObserved =
      observedResultDescription !== undefined
        ? observedResultDescription
        : description !== undefined
          ? description
          : undefined;
    if (!Array.isArray(traceIds) || traceIds.length === 0) {
      return {
        ok: false,
        code: 'MISSING_TRACE_EVIDENCE',
        error: 'Experience requires at least one real traceId from this agent.',
      };
    }

    const matchedTraces = [];
    for (const tid of traceIds) {
      if (typeof tid === 'string' && (tid.startsWith('src_') || tid.startsWith('claim_'))) {
        return {
          ok: false,
          code: 'EXTERNAL_SOURCE_NOT_EXECUTION_TRACE',
          error: `External web source '${tid}' cannot be used as an execution traceId. Pass informational web references in 'sourceIds' alongside real execution 'traceIds'.`,
        };
      }
      const t = this._traceMap.get(tid);
      if (!t) {
        return {
          ok: false,
          code: 'UNKNOWN_TRACE_ID',
          error: `Trace '${tid}' does not exist in this agent's experience store.`,
        };
      }
      if (t.capability?.id !== capabilityId) {
        return {
          ok: false,
          code: 'CAPABILITY_MISMATCH',
          error: `Trace '${tid}' belongs to '${t.capability?.id}', not '${capabilityId}'.`,
        };
      }
      matchedTraces.push(t);
    }

    const requiredStrings = {
      taskContext,
      capabilityId,
      actionDescription,
      observedResultDescription: resolvedObserved,
      interpretationDescription: resolvedInterpretation,
    };
    for (const [k, v] of Object.entries(requiredStrings)) {
      if (typeof v !== 'string' || !v.trim()) {
        return {
          ok: false,
          code: 'INVALID_EXPERIENCE_INPUT',
          error: `Missing required non-empty string field '${k}'.`,
        };
      }
    }

    // Reject mixed versions or mixed contract hashes across cited traces.
    const versions = new Set(matchedTraces.map((t) => t.capability?.version ?? 'unknown'));
    const hashes = new Set(matchedTraces.map((t) => t.contract_hash ?? null));
    if (versions.size > 1 || hashes.size > 1) {
      return {
        ok: false,
        code: 'MIXED_CONTRACT_EVIDENCE',
        error: 'All cited traceIds must belong to the same capability version and contract_hash.',
      };
    }

    // An unexecuted dry-run preview cannot prove that the target tool executed successfully.
    const allDryRun = matchedTraces.every((t) => t.dryRunOnly || t.executed === false);
    const allFailed = matchedTraces.every((t) => t.execution_ok === false);

    // Optional structured proposition: validate schema AND verify supporting traces actually satisfy it.
    const rawClaim = claimSpec ?? structuredClaim ?? null;
    const claimNorm = normalizeClaimSpec(rawClaim);
    if (!claimNorm.ok) {
      return { ok: false, code: 'INVALID_CLAIM_SPEC', error: claimNorm.error };
    }
    const normalizedClaimSpec = claimNorm.spec;
    if (normalizedClaimSpec) {
      const okTraces = matchedTraces.filter((t) => !t.dryRunOnly && t.executed !== false && t.execution_ok !== false);
      if (okTraces.length === 0) {
        return {
          ok: false,
          code: 'CLAIM_NOT_SUPPORTED_BY_EVIDENCE',
          error: 'A structured claimSpec requires at least one executed successful supporting trace.',
        };
      }
      for (const t of okTraces) {
        const evalRes = this._evaluateClaimOnTrace(t, normalizedClaimSpec);
        if (!evalRes.evaluated || !evalRes.held) {
          return {
            ok: false,
            code: 'CLAIM_NOT_SUPPORTED_BY_EVIDENCE',
            traceId: t.trace_id,
            reason: evalRes.evaluated ? 'supporting_trace_contradicts_claim_spec' : evalRes.reason,
            expected: normalizedClaimSpec.expected,
            actual: evalRes.actual,
            error: `Supporting trace '${t.trace_id}' does not satisfy registered claimSpec (${normalizedClaimSpec.field ?? '$root'} ${normalizedClaimSpec.operator} ${JSON.stringify(normalizedClaimSpec.expected)}).`,
          };
        }
        if (normalizedClaimSpec.applicabilityDomain != null) {
          const domCheck = this._evaluateApplicabilityDomain(t.trace_id, normalizedClaimSpec.applicabilityDomain);
          if (domCheck.status === 'out_of_domain') {
            return {
              ok: false,
              code: 'CLAIM_NOT_SUPPORTED_BY_EVIDENCE',
              traceId: t.trace_id,
              reason: 'supporting_trace_out_of_applicability_domain',
              domainCheck: domCheck,
              error: `Supporting trace '${t.trace_id}' falls outside registered applicabilityDomain (${domCheck.reason}).`,
            };
          }
        }
      }
    }

    // Atomic supersede / revision validation BEFORE any mutation.
    let prior = null;
    if (supersedesId != null) {
      prior = this.experiences.get(supersedesId);
      if (!prior) {
        return {
          ok: false,
          code: 'SUPERSEDE_TARGET_NOT_FOUND',
          error: `Prior experience '${supersedesId}' not found.`,
        };
      }
      if (prior.capability?.id !== capabilityId) {
        return {
          ok: false,
          code: 'SUPERSEDE_CAPABILITY_MISMATCH',
          error: `Cannot supersede '${supersedesId}' (${prior.capability?.id}) with '${capabilityId}'.`,
        };
      }
      if (expectedRevision != null && prior.revision !== expectedRevision) {
        return {
          ok: false,
          code: 'REVISION_CONFLICT',
          expectedRevision,
          actualRevision: prior.revision,
          error: `Revision conflict on '${supersedesId}': expected ${expectedRevision}, actual ${prior.revision}.`,
        };
      }
    }

    const firstTrace = matchedTraces[0];
    const id = makeId('exp');
    const nowIso = new Date().toISOString();
    const conds = Array.isArray(applicabilityConditions)
      ? applicabilityConditions.filter((c) => typeof c === 'string' && c.trim())
      : typeof applicabilityConditions === 'string' && applicabilityConditions.trim()
        ? [applicabilityConditions.trim()]
        : [];

    const entry = {
      id,
      experience_id: id,
      revision: prior ? (prior.revision ?? 1) + 1 : 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: expiresAt ?? null,
      status: 'unverified_hypothesis',
      interpretation: {
        status: 'unverified_hypothesis',
        description: resolvedInterpretation.trim(),
      },
      applicabilityFlags: normalizeFlags({}),
      disputed: false,
      challenges: [],
      capability: {
        id: capabilityId,
        version: firstTrace.capability?.version ?? 'unknown',
      },
      contract_hash: firstTrace.contract_hash ?? null,
      taskContext: taskContext.trim(),
      actionDescription: actionDescription.trim(),
      observedResultDescription: resolvedObserved.trim(),
      interpretationDescription: resolvedInterpretation.trim(),
      applicabilityConditions: conds,
      claimSpec: normalizedClaimSpec,
      observationSource: 'self_report',
      evidence: {
        traceIds: [...new Set(traceIds)],
        sourceIds: Array.isArray(sourceIds)
          ? [...new Set(sourceIds.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()))]
          : [],
        counterexample_trace_ids: prior ? [...(prior.evidence?.counterexample_trace_ids ?? [])] : [],
        allDryRun,
        allFailed,
        executedCount: matchedTraces.filter((t) => t.executed !== false).length,
      },
      verification: null,
      counterexamples: prior ? structuredClone(prior.counterexamples ?? []) : [],
      supersedesId: prior ? prior.id : null,
      supersededBy: null,
      history: [
        {
          ts: nowIso,
          action: prior ? 'revised' : 'created',
          status: 'unverified_hypothesis',
          ...(prior ? { supersedesId: prior.id, fromRevision: prior.revision } : {}),
        },
      ],
    };

    // Commit atomically: both new entry and prior supersede happen together.
    this.experiences.set(id, entry);
    if (prior) {
      prior.status = 'superseded';
      prior.interpretation = { status: 'superseded', description: prior.interpretationDescription };
      prior.supersededBy = id;
      prior.revision = (prior.revision ?? 1) + 1;
      prior.updatedAt = nowIso;
      prior.history.push({ ts: nowIso, action: 'superseded', supersededBy: id });
    }
    this._enforceExperienceCapacity();
    this._indexDirty = true;
    this._invalidateDerivedCaches(capabilityId);
    this._saveToDisk();

    const cloned = structuredClone(entry);
    return {
      ok: true,
      id: cloned.id,
      experience_id: cloned.id,
      status: cloned.status,
      revision: cloned.revision,
      interpretation: cloned.interpretation,
      experience: cloned,
      ...(prior ? { superseded: { id: prior.id, status: prior.status, revision: prior.revision } } : {}),
    };
  }

  /**
   * Challenge an experience without requiring a counterexample trace yet.
   * Marks the experience as `disputed: true` while preserving original status.
   */
  challengeExperience({ id, expectedRevision = null, reason, checkToRun = null, challenger = 'model' } = {}) {
    const exp = this.experiences.get(id);
    if (!exp) {
      return { ok: false, code: 'EXPERIENCE_NOT_FOUND', error: `Experience '${id}' not found.` };
    }
    const revErr = this._checkRevision(exp, id, expectedRevision);
    if (revErr) return revErr;
    if (typeof reason !== 'string' || !reason.trim()) {
      return { ok: false, code: 'MISSING_REASON', error: 'challenge_experience requires a non-empty reason.' };
    }

    const nowIso = new Date().toISOString();
    const challenge = {
      challengeId: makeId('chg'),
      ts: nowIso,
      challenger,
      reason: reason.trim(),
      checkToRun: typeof checkToRun === 'string' && checkToRun.trim() ? checkToRun.trim() : null,
    };
    exp.disputed = true;
    exp.challenges.push(challenge);
    exp.revision = (exp.revision ?? 1) + 1;
    exp.updatedAt = nowIso;
    exp.history.push({ ts: nowIso, action: 'challenged', challengeId: challenge.challengeId, reason: challenge.reason });
    this._indexDirty = true;
    this._invalidateDerivedCaches(exp.capability?.id);
    this._saveToDisk();

    return {
      ok: true,
      id: exp.id,
      status: exp.status,
      disputed: exp.disputed,
      revision: exp.revision,
      challenge,
    };
  }

  /**
   * Refute an experience with a counterexample trace, claim, and conflict basis.
   * Enforces same capability & contract. If contradiction cannot be verified by machine
   * (e.g., ordinary successful execution with no independentCheck asserting conflict),
   * downgrades safely to a dispute/challenge instead of falsely marking `refuted`.
   */
  _evaluateClaimOnTrace(trace, spec) {
    const { field = null, operator = null, expected } = spec;
    const hasObs = trace.observedValue !== undefined && trace.observedValue !== null;
    let raw = hasObs && (typeof trace.observedValue === 'object' || trace.resultSummary == null)
      ? trace.observedValue
      : (trace.resultSummary ?? trace.observedResult ?? null);
    if (raw === null || raw === undefined) {
      return { evaluated: false, reason: 'trace_missing_observed_output' };
    }
    if (typeof raw === 'string' && field != null) {
      try {
        raw = JSON.parse(raw);
      } catch {
        return { evaluated: false, reason: 'trace_output_not_structured_for_field_lookup' };
      }
    }

    let actual = raw;
    if (field != null) {
      const parts = String(field).split('.');
      for (const part of parts) {
        if (actual == null || typeof actual !== 'object') {
          actual = undefined;
          break;
        }
        if (part === 'length' && (Array.isArray(actual) || typeof actual === 'string')) {
          actual = actual.length;
        } else if (Object.hasOwn(actual, part)) {
          actual = actual[part];
        } else {
          actual = undefined;
          break;
        }
      }
    }
    if (actual === undefined) {
      return { evaluated: false, reason: 'field_not_present_in_trace_output' };
    }

    let held = false;
    switch (operator) {
      case 'eq':
        held = isDeepStrictEqual(actual, expected);
        break;
      case 'neq':
        held = !isDeepStrictEqual(actual, expected);
        break;
      case 'gte':
        held = typeof actual === 'number' && typeof expected === 'number' && actual >= expected;
        break;
      case 'gt':
        held = typeof actual === 'number' && typeof expected === 'number' && actual > expected;
        break;
      case 'lte':
        held = typeof actual === 'number' && typeof expected === 'number' && actual <= expected;
        break;
      case 'lt':
        held = typeof actual === 'number' && typeof expected === 'number' && actual < expected;
        break;
      case 'includes':
        held = (Array.isArray(actual) || typeof actual === 'string') && actual.includes(expected);
        break;
      case 'length_eq':
        held = (Array.isArray(actual) || typeof actual === 'string') && actual.length === expected;
        break;
      case 'length_gte':
        held = (Array.isArray(actual) || typeof actual === 'string') && actual.length >= expected;
        break;
    }

    return { evaluated: true, held, field, operator, expected, actual };
  }

  refuteExperience({
    id,
    expectedRevision = null,
    counterexampleTraceId,
    claim = '',
    conflictBasis = '',
    independentCheck = null,
    applicability = null,
    note = '',
  } = {}) {
    const exp = this.experiences.get(id);
    if (!exp) {
      return { ok: false, code: 'EXPERIENCE_NOT_FOUND', error: `Experience '${id}' not found.` };
    }
    const revErr = this._checkRevision(exp, id, expectedRevision);
    if (revErr) return revErr;
    if (exp.status === 'refuted' && exp.counterexamples.some((c) => c.traceId === counterexampleTraceId)) {
      return {
        ok: true,
        refuted: true,
        idempotentReplay: true,
        id: exp.id,
        status: exp.status,
        revision: exp.revision,
        counterexample: exp.counterexamples.find((c) => c.traceId === counterexampleTraceId),
        experience: structuredClone(exp),
      };
    }
    if (exp.status === 'superseded' || exp.status === 'refuted') {
      return {
        ok: false,
        code: 'TERMINAL_STATUS',
        status: exp.status,
        error: `Experience '${id}' is in terminal status '${exp.status}' and cannot be refuted.`,
      };
    }
    const ceTrace = this._traceMap.get(counterexampleTraceId);
    if (!ceTrace) {
      return {
        ok: false,
        code: 'UNKNOWN_COUNTEREXAMPLE_TRACE',
        error: `Counterexample trace '${counterexampleTraceId}' not found in this agent.`,
      };
    }
    if (ceTrace.capability?.id !== exp.capability?.id) {
      return {
        ok: false,
        code: 'CAPABILITY_MISMATCH',
        error: `Counterexample trace '${counterexampleTraceId}' belongs to '${ceTrace.capability?.id}', not '${exp.capability?.id}'.`,
      };
    }
    if ((ceTrace.contract_hash ?? null) !== (exp.contract_hash ?? null)) {
      return {
        ok: false,
        code: 'CONTRACT_MISMATCH',
        error: 'Counterexample trace contract_hash differs from the experience; mark stale instead of refuting.',
      };
    }
    if ((exp.evidence?.traceIds ?? []).includes(counterexampleTraceId)) {
      return {
        ok: false,
        code: 'NON_INDEPENDENT_TRACE',
        error: 'Counterexample traceId must be independent from supporting traceIds.',
      };
    }
    if (ceTrace.dryRunOnly || ceTrace.executed === false) {
      return {
        ok: false,
        code: 'UNEXECUTED_COUNTEREXAMPLE',
        error: 'An unexecuted dry-run cannot serve as a runtime counterexample.',
      };
    }

    const effectiveClaim = (claim || exp.interpretationDescription || '').trim();
    const effectiveBasis = (conflictBasis || note || '').trim();
    if (!effectiveBasis) {
      return {
        ok: false,
        code: 'MISSING_CONFLICT_BASIS',
        error: 'refute_experience requires conflictBasis explaining the contradiction.',
      };
    }

    const nowIso = new Date().toISOString();

    // Version change belongs to applicability/scope drift, NOT refuting the original version's conclusion.
    const expVer = exp.capability?.version ?? 'unknown';
    const ceVer = ceTrace.capability?.version ?? 'unknown';
    if (expVer !== ceVer) {
      if (expVer === 'unknown' || ceVer === 'unknown') {
        const challenge = {
          challengeId: makeId('chl'),
          ts: nowIso,
          challenger: 'refute_downgrade',
          reason: effectiveBasis,
          counterexampleTraceId,
          downgradeReason: 'capability_version_unknown',
        };
        exp.challenges = Array.isArray(exp.challenges) ? exp.challenges : [];
        exp.challenges.push(challenge);
        exp.disputed = true;
        exp.revision = (exp.revision ?? 1) + 1;
        exp.updatedAt = nowIso;
        exp.history.push({
          ts: nowIso,
          action: 'challenged',
          counterexampleTraceId,
          reason: effectiveBasis,
          downgradeReason: 'capability_version_unknown',
        });
        this._indexDirty = true;
        this._invalidateDerivedCaches(exp.capability?.id);
        this._saveToDisk();
        return {
          ok: true,
          refuted: false,
          downgradedTo: 'challenge',
          code: 'VERSION_UNKNOWN',
          id: exp.id,
          status: exp.status,
          disputed: true,
          revision: exp.revision,
          challenge,
          experience: structuredClone(exp),
        };
      }
      exp.applicabilityFlags = { ...normalizeFlags(exp.applicabilityFlags), stale: true };
      exp.staleReason = `capability_version_changed:${expVer}->${ceVer}`;
      exp.revision = (exp.revision ?? 1) + 1;
      exp.updatedAt = nowIso;
      exp.history.push({
        ts: nowIso,
        action: 'scope_changed',
        counterexampleTraceId,
        previousVersion: expVer,
        observedVersion: ceVer,
        note: effectiveBasis,
      });
      this._indexDirty = true;
      this._invalidateDerivedCaches(exp.capability?.id);
      this._saveToDisk();
      return {
        ok: true,
        refuted: false,
        downgradedTo: 'scope_changed',
        code: 'CAPABILITY_VERSION_CHANGED',
        id: exp.id,
        status: exp.status,
        applicabilityFlags: { ...exp.applicabilityFlags },
        revision: exp.revision,
        note: `Capability version changed (${expVer} -> ${ceVer}); marked stale for applicability review instead of refuting.`,
        experience: structuredClone(exp),
      };
    }

    // Applicability boundary check: different applicability scope routes to scope_changed, never refuting.
    const effectiveCeApp =
      typeof applicability === 'string' && applicability.trim()
        ? applicability.trim()
        : typeof independentCheck?.applicability === 'string' && independentCheck.applicability.trim()
          ? independentCheck.applicability.trim()
          : null;
    if (exp.claimSpec?.applicability && effectiveCeApp && effectiveCeApp !== exp.claimSpec.applicability) {
      exp.applicabilityFlags = { ...normalizeFlags(exp.applicabilityFlags), stale: true };
      exp.staleReason = `applicability_mismatch:${exp.claimSpec.applicability}->${effectiveCeApp}`;
      exp.revision = (exp.revision ?? 1) + 1;
      exp.updatedAt = nowIso;
      exp.history.push({
        ts: nowIso,
        action: 'scope_changed',
        counterexampleTraceId,
        expectedApplicability: exp.claimSpec.applicability,
        observedApplicability: effectiveCeApp,
        note: effectiveBasis,
      });
      this._indexDirty = true;
      this._invalidateDerivedCaches(exp.capability?.id);
      this._saveToDisk();
      return {
        ok: true,
        refuted: false,
        downgradedTo: 'scope_changed',
        code: 'APPLICABILITY_MISMATCH',
        id: exp.id,
        status: exp.status,
        applicabilityFlags: { ...exp.applicabilityFlags },
        revision: exp.revision,
        note: `Counterexample applicability '${effectiveCeApp}' differs from registered applicability '${exp.claimSpec.applicability}'; routed to scope review instead of refuting.`,
        experience: structuredClone(exp),
      };
    }

    const downgradeToChallenge = (code, downgradeReason) => {
      const challenge = {
        challengeId: makeId('chl'),
        ts: nowIso,
        challenger: 'refute_downgrade',
        reason: effectiveBasis,
        counterexampleTraceId,
        downgradeReason,
      };
      exp.challenges = Array.isArray(exp.challenges) ? exp.challenges : [];
      exp.challenges.push(challenge);
      exp.disputed = true;
      exp.revision = (exp.revision ?? 1) + 1;
      exp.updatedAt = nowIso;
      exp.history.push({
        ts: nowIso,
        action: 'challenged',
        counterexampleTraceId,
        reason: effectiveBasis,
        downgradeReason,
      });
      this._indexDirty = true;
      this._invalidateDerivedCaches(exp.capability?.id);
      this._saveToDisk();
      return {
        ok: true,
        refuted: false,
        downgradedTo: 'challenge',
        code,
        downgradeReason,
        id: exp.id,
        status: exp.status,
        disputed: true,
        revision: exp.revision,
        challenge,
        experience: structuredClone(exp),
      };
    };

    // Machine-verify that the host-recorded counterexample trace contradicts the ORIGINAL proposition.
    const traceFailed = ceTrace.ok === false || ceTrace.execution_ok === false || ceTrace.business_ok === false;
    let checkOutcome;
    if (exp.claimSpec) {
      // 1. Registered claimSpec exists: forbid swapping metric/field, operator, or expected value (C4).
      if (independentCheck && typeof independentCheck === 'object') {
        const reqField = independentCheck.field !== undefined ? independentCheck.field : independentCheck.metric;
        if (reqField !== undefined && reqField !== exp.claimSpec.field) {
          return {
            ok: false,
            code: 'CLAIM_SPEC_MISMATCH',
            expectedClaimSpec: exp.claimSpec,
            error: `Cannot swap claim field from '${exp.claimSpec.field}' to '${reqField}' during refutation.`,
          };
        }
        if (independentCheck.operator !== undefined && independentCheck.operator !== exp.claimSpec.operator) {
          return {
            ok: false,
            code: 'CLAIM_SPEC_MISMATCH',
            expectedClaimSpec: exp.claimSpec,
            error: `Cannot swap claim operator from '${exp.claimSpec.operator}' to '${independentCheck.operator}' during refutation.`,
          };
        }
        if (independentCheck.expected !== undefined && !isDeepStrictEqual(independentCheck.expected, exp.claimSpec.expected)) {
          return {
            ok: false,
            code: 'CLAIM_SPEC_MISMATCH',
            expectedClaimSpec: exp.claimSpec,
            error: `Cannot swap claim expected value from ${JSON.stringify(exp.claimSpec.expected)} to ${JSON.stringify(independentCheck.expected)} during refutation.`,
          };
        }
      }

      // 2. Input comparability check (E1/E2 vs C8 vs class-domain claims):
      // For sample-scoped claims, host-computed inputDigest must match a supporting trace when present.
      const supportingTraces = (exp.evidence?.traceIds ?? [])
        .map((tid) => this._traceMap.get(tid))
        .filter(Boolean);
      const supportingDigests = supportingTraces.map((t) => t.inputDigest).filter(Boolean);
      const scopeKind = exp.claimSpec.scopeKind ?? 'sample';
      if (exp.claimSpec.applicabilityDomain != null) {
        const domainCheck = this._evaluateApplicabilityDomain(ceTrace.trace_id, exp.claimSpec.applicabilityDomain);
        if (domainCheck.status === 'out_of_domain') {
          exp.updatedAt = nowIso;
          exp.history.push({
            ts: nowIso,
            action: 'out_of_applicability_domain',
            counterexampleTraceId,
            reason: domainCheck.reason,
            note: effectiveBasis,
          });
          this._saveToDisk();
          return {
            ok: true,
            refuted: false,
            code: 'OUT_OF_APPLICABILITY_DOMAIN',
            id: exp.id,
            status: exp.status,
            revision: exp.revision,
            domainCheck,
            note: `Counterexample trace '${counterexampleTraceId}' is outside the registered applicabilityDomain (${domainCheck.reason}); experience status left unchanged.`,
            experience: structuredClone(exp),
          };
        }
        if (domainCheck.status === 'unverifiable') {
          return downgradeToChallenge('APPLICABILITY_DOMAIN_UNVERIFIABLE', domainCheck.reason);
        }
      }

      if (scopeKind !== 'class' && supportingDigests.length > 0 && ceTrace.inputDigest && !supportingDigests.includes(ceTrace.inputDigest)) {
        exp.applicabilityFlags = { ...normalizeFlags(exp.applicabilityFlags), stale: true };
        exp.staleReason = `input_digest_mismatch:${supportingDigests[0]}->${ceTrace.inputDigest}`;
        exp.revision = (exp.revision ?? 1) + 1;
        exp.updatedAt = nowIso;
        exp.history.push({
          ts: nowIso,
          action: 'scope_changed',
          counterexampleTraceId,
          expectedInputDigests: supportingDigests,
          observedInputDigest: ceTrace.inputDigest,
          note: effectiveBasis,
        });
        this._indexDirty = true;
        this._invalidateDerivedCaches(exp.capability?.id);
        this._saveToDisk();
        return {
          ok: true,
          refuted: false,
          downgradedTo: 'scope_changed',
          code: 'INPUT_MISMATCH',
          id: exp.id,
          status: exp.status,
          applicabilityFlags: { ...exp.applicabilityFlags },
          revision: exp.revision,
          note: 'Counterexample trace used a different input than the supporting sample; routed to scope review instead of refuting.',
          experience: structuredClone(exp),
        };
      }

      // 3. Execution failure vs metric observation (E3/E4):
      // A failed execution without a comparable metric value CANNOT refute a metric/value claim!
      const isAvailabilityClaim =
        exp.claimSpec.claimKind === 'availability' ||
        ['ok', 'execution_ok', 'business_ok'].includes(exp.claimSpec.field);
      if (traceFailed) {
        if (!isAvailabilityClaim) {
          const reason =
            ceTrace.execution_ok === false
              ? 'execution_failed'
              : ceTrace.business_ok === false
                ? 'business_failed'
                : 'trace_failed_without_metric';
          return downgradeToChallenge('EXECUTION_FAILED_NO_METRIC_OBSERVATION', reason);
        }
        checkOutcome = { verified: true, reason: 'availability_claim_contradicted_by_failure' };
      } else {
        const evalRes = this._evaluateClaimOnTrace(ceTrace, exp.claimSpec);
        if (!evalRes.evaluated) {
          return downgradeToChallenge('CONTRADICTION_NOT_VERIFIED', evalRes.reason);
        }
        if (evalRes.held) {
          return downgradeToChallenge('CONTRADICTION_NOT_VERIFIED', 'trace_output_satisfied_expectation');
        }
        checkOutcome = {
          verified: true,
          reason: 'registered_claim_contradicted',
          scopeKind,
          field: evalRes.field,
          operator: evalRes.operator,
          expected: evalRes.expected,
          actual: evalRes.actual,
        };
      }
    } else if (traceFailed) {
      // Legacy unstructured availability experience with no claimSpec: failed trace still refutes.
      checkOutcome = { verified: true, reason: 'trace_execution_or_business_failed' };
    } else {
      // Free-text experience without a registered structured claimSpec cannot be machine-refuted
      // by a caller-invented independentCheck; downgrade to challenge for human/independent review.
      return downgradeToChallenge('UNSTRUCTURED_EXPERIENCE_REQUIRES_REVIEW', 'experience_has_no_registered_claim_spec');
    }

    const ceRecord = {
      traceId: counterexampleTraceId,
      ts: nowIso,
      claim: effectiveClaim,
      conflictBasis: effectiveBasis,
      independentCheck: independentCheck ?? null,
      verificationOutcome: checkOutcome,
    };
    if (!exp.counterexamples.some((c) => c.traceId === counterexampleTraceId)) {
      exp.counterexamples.push(ceRecord);
    }
    exp.evidence.counterexample_trace_ids = [...new Set(exp.counterexamples.map((c) => c.traceId))];
    exp.status = 'refuted';
    exp.interpretation = { status: 'refuted', description: exp.interpretationDescription };
    exp.disputed = true;
    exp.revision = (exp.revision ?? 1) + 1;
    exp.updatedAt = nowIso;
    exp.history.push({
      ts: nowIso,
      action: 'refuted',
      counterexampleTraceId,
      conflictBasis: effectiveBasis,
      verificationOutcome: checkOutcome,
    });
    this._indexDirty = true;
    this._invalidateDerivedCaches(exp.capability?.id);
    this._saveToDisk();

    return {
      ok: true,
      refuted: true,
      id: exp.id,
      status: exp.status,
      revision: exp.revision,
      counterexample: ceRecord,
      experience: structuredClone(exp),
    };
  }

  /**
   * Backward-compatible alias for refuteExperience.
   */
  refuteWithCounterexample(experienceId, { counterexampleTraceId, note = '', claim = '', conflictBasis = '', independentCheck = null, applicability = null } = {}) {
    return this.refuteExperience({
      id: experienceId,
      counterexampleTraceId,
      claim,
      conflictBasis: conflictBasis || note,
      independentCheck,
      applicability,
      note,
    });
  }

  /**
   * Update experience status.
   *
   * Strict Section 7.2 gate:
   * - Promoting to `verified` REQUIRES a verifiable external check (`verification`)
   *   bound to a real trace of this capability (`independent_checker` or `human_confirmation`).
   * - Self-report or bare `executed !== false` is REJECTED with `VERIFICATION_EVIDENCE_REQUIRED`.
   */
  updateStatus(experienceId, status, note = '', { verification = null, expectedRevision = null } = {}) {
    if (!EXPERIENCE_STATUSES.includes(status)) {
      return { ok: false, code: 'INVALID_STATUS', error: `Invalid status '${status}'.` };
    }
    const exp = this.experiences.get(experienceId);
    if (!exp) {
      return { ok: false, code: 'EXPERIENCE_NOT_FOUND', error: `Experience '${experienceId}' not found.` };
    }
    const revErr = this._checkRevision(exp, experienceId, expectedRevision);
    if (revErr) return revErr;
    if ((exp.status === 'superseded' || exp.status === 'refuted') && status !== exp.status) {
      return {
        ok: false,
        code: 'TERMINAL_STATUS',
        status: exp.status,
        error: `Experience '${experienceId}' is in terminal status '${exp.status}' and cannot transition to '${status}'.`,
      };
    }

    if (status === 'verified') {
      if (!this._isValidVerificationObject(verification)) {
        return {
          ok: false,
          code: 'VERIFICATION_EVIDENCE_REQUIRED',
          error:
            'Cannot promote to verified from self-report or bare executed!==false. Provide verification { checkerType: "independent_checker"|"human_confirmation", targetTraceId, assertion, checkResult: "passed" }.',
        };
      }
      const targetTrace = this._traceMap.get(verification.targetTraceId);
      if (!targetTrace) {
        return {
          ok: false,
          code: 'VERIFICATION_TRACE_NOT_FOUND',
          error: `Verification targetTraceId '${verification.targetTraceId}' not found in this agent.`,
        };
      }
      if (targetTrace.capability?.id !== exp.capability?.id) {
        return {
          ok: false,
          code: 'VERIFICATION_CAPABILITY_MISMATCH',
          error: `Verification trace belongs to '${targetTrace.capability?.id}', not '${exp.capability?.id}'.`,
        };
      }
      if ((targetTrace.contract_hash ?? null) !== (exp.contract_hash ?? null)) {
        return {
          ok: false,
          code: 'VERIFICATION_CONTRACT_MISMATCH',
          error: 'Verification trace contract_hash differs from the experience contract_hash.',
        };
      }
      const expVer = exp.capability?.version ?? 'unknown';
      const targetVer = targetTrace.capability?.version ?? 'unknown';
      if (expVer !== 'unknown' && targetVer !== 'unknown' && expVer !== targetVer) {
        return {
          ok: false,
          code: 'VERIFICATION_VERSION_MISMATCH',
          error: `Verification trace version '${targetVer}' differs from experience version '${expVer}'.`,
        };
      }
      if (targetTrace.dryRunOnly || targetTrace.executed === false || targetTrace.execution_ok === false) {
        return {
          ok: false,
          code: 'VERIFICATION_TRACE_NOT_EXECUTED_OK',
          error: 'Verification target trace must be an actually executed successful invocation.',
        };
      }
      exp.verification = {
        checkerType: verification.checkerType,
        targetTraceId: verification.targetTraceId,
        assertion: verification.assertion.trim(),
        scope: verification.scope ?? null,
        checkResult: 'passed',
        checkedAt: verification.checkedAt ?? new Date().toISOString(),
      };
    }

    const nowIso = new Date().toISOString();
    exp.status = status;
    exp.interpretation = { status, description: exp.interpretationDescription };
    exp.revision = (exp.revision ?? 1) + 1;
    exp.updatedAt = nowIso;
    exp.history.push({ ts: nowIso, action: 'status_change', status, note });
    this._indexDirty = true;
    this._invalidateDerivedCaches(exp.capability?.id);
    this._saveToDisk();

    return { ok: true, experience: structuredClone(exp) };
  }

  /**
   * Forget an experience cleanly and idempotently (Section 7.2).
   * - Supports `dryRun: true` preview.
   * - Removes hypothesis body, search index, derived learning cache, and reverse-reference text.
   * - Removes unreferenced local traces only; retains shared traces and reports retained categories.
   */
  forgetExperience({ id, expectedRevision = null, dryRun = false } = {}) {
    if (!id || typeof id !== 'string') {
      return { ok: false, code: 'INVALID_ID', error: 'forget_experience requires a string id.' };
    }
    const exp = this.experiences.get(id);
    if (!exp) {
      return {
        ok: true,
        id,
        alreadyForgotten: true,
        removed: false,
        removedTraces: [],
        retainedCategories: [
          { category: 'dsh_conversation_history', reason: 'GIH 无法修改宿主既有对话记录或外部副作用' },
        ],
      };
    }

    const revErr = this._checkRevision(exp, id, expectedRevision);
    if (revErr) return revErr;

    // Compute which local traces are referenced ONLY by this experience.
    const ownTraceIds = new Set([
      ...(exp.evidence?.traceIds ?? []),
      ...(exp.verification?.targetTraceId ? [exp.verification.targetTraceId] : []),
      ...(exp.counterexamples ?? []).map((c) => c.traceId).filter(Boolean),
    ]);
    const referencedElsewhere = new Set();
    const reverseLinkedIds = [];
    for (const other of this.experiences.values()) {
      if (other.id === id) continue;
      for (const tid of other.evidence?.traceIds ?? []) referencedElsewhere.add(tid);
      if (other.verification?.targetTraceId) referencedElsewhere.add(other.verification.targetTraceId);
      for (const c of other.counterexamples ?? []) {
        if (c.traceId) referencedElsewhere.add(c.traceId);
      }
      if (other.supersededBy === id || other.supersedesId === id) {
        reverseLinkedIds.push(other.id);
      }
    }

    const removableTraces = [...ownTraceIds].filter((tid) => !referencedElsewhere.has(tid) && this._traceMap.has(tid));
    const sharedTraces = [...ownTraceIds].filter((tid) => referencedElsewhere.has(tid));

    const retainedCategories = [
      { category: 'dsh_conversation_history', reason: '遗忘仅覆盖 GIH 托管数据，无法抹除 DSH 对话历史、宿主日志或外部副作用' },
    ];
    if (sharedTraces.length > 0) {
      retainedCategories.push({
        category: 'shared_local_traces',
        count: sharedTraces.length,
        reason: '这些轨迹仍被其他未删除经验引用',
      });
    }

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        id,
        revision: exp.revision,
        capabilityId: exp.capability?.id,
        wouldRemoveExperience: true,
        wouldRemoveTraces: removableTraces,
        wouldClearReverseLinks: reverseLinkedIds,
        retainedCategories,
      };
    }

    const capId = exp.capability?.id;
    this.experiences.delete(id);
    this.forgottenIds.add(id);

    for (const tid of removableTraces) {
      this._traceMap.delete(tid);
      this._traceInputFacts.delete(tid);
    }

    // Scrub reverse references across all remaining experiences so deleted IDs cannot leak back.
    this._scrubReverseLinks(id, 'linked_experience_forgotten');

    // Rebuild index immediately so forgotten terms are purged from BM25.
    this._rebuildIndex();
    this._invalidateDerivedCaches(capId);
    this._saveToDisk();

    return {
      ok: true,
      id,
      removed: true,
      alreadyForgotten: false,
      removedTraces: removableTraces,
      clearedReverseLinks: reverseLinkedIds,
      retainedCategories,
    };
  }

  deleteExperience(experienceId) {
    const res = this.forgetExperience({ id: experienceId });
    return Boolean(res.ok && res.removed);
  }

  query({
    id = null,
    query = '',
    capabilityId = null,
    includeRefuted = false,
    includeStale = false,
    includeSuperseded = false,
    includeExpired = false,
    includeEvidenceMissing = false,
    includeEvidence = false,
    cursor = null,
    limit = 6,
  } = {}) {
    this._refreshApplicabilityFlags();
    this._ensureIndex();

    if (id) {
      const exp = this.experiences.get(id);
      if (!exp) {
        return {
          found: false,
          totalStored: this.experiences.size,
          returned: 0,
          hasMore: false,
          nextCursor: null,
          experiences: [],
        };
      }
      const out = this._formatExperience(exp, includeEvidence);
      return {
        found: true,
        totalStored: this.experiences.size,
        returned: 1,
        hasMore: false,
        nextCursor: null,
        experiences: [out],
      };
    }

    const offset = cursor ? decodeCursor(cursor) : 0;
    if (cursor && offset === null) {
      return {
        ok: false,
        code: 'INVALID_CURSOR',
        error: 'Invalid experience query cursor.',
        experiences: [],
      };
    }

    const filter = (exp) => {
      if (capabilityId && exp.capability?.id !== capabilityId) return false;
      if (!includeRefuted && exp.status === 'refuted') return false;
      if (!includeSuperseded && exp.status === 'superseded') return false;
      const flags = exp.applicabilityFlags;
      if (!includeStale && flags.stale) return false;
      if (!includeExpired && flags.expired) return false;
      if (!includeEvidenceMissing && flags.evidence_missing) return false;
      return true;
    };

    const maxLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
    let allMatched;
    if (query && query.trim()) {
      allMatched = this.index
        .search(query, { limit: this.experiences.size || 1, filter })
        .map((r) => r.item);
    } else {
      allMatched = [...this.experiences.values()].filter(filter).reverse();
    }

    const slice = allMatched.slice(offset, offset + maxLimit);
    const hasMore = offset + slice.length < allMatched.length;

    return {
      totalStored: this.experiences.size,
      totalMatched: allMatched.length,
      returned: slice.length,
      hasMore,
      nextCursor: hasMore ? encodeCursor(offset + slice.length) : null,
      experiences: slice.map((e) => this._formatExperience(e, includeEvidence)),
    };
  }

  _formatExperience(exp, includeEvidence) {
    const out = structuredClone(exp);
    if (includeEvidence) {
      out.resolvedTraces = (exp.evidence?.traceIds ?? [])
        .map((tid) => this._traceMap.get(tid))
        .filter(Boolean)
        .map((t) => structuredClone(t));
    }
    return out;
  }

  promoteToSkillDraft(experienceId) {
    const exp = this.experiences.get(experienceId);
    if (!exp) return { ok: false, error: `Experience '${experienceId}' not found.` };
    if (exp.status !== 'verified') {
      return {
        ok: false,
        code: 'REQUIRES_VERIFIED_EXPERIENCE',
        error: `Only verified experiences can be promoted to skill drafts (current status: ${exp.status}).`,
      };
    }
    const slug = String(exp.capability?.id || 'capability')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'capability';
    const name = `gih-exp-${slug}`;
    const descText = `Verified operational note for ${exp.capability?.id}: ${exp.interpretationDescription}`.replace(/\s+/g, ' ').trim();
    const content = [
      '---',
      `name: ${JSON.stringify(name)}`,
      `description: ${JSON.stringify(descText)}`,
      '---',
      '',
      `# ${name}`,
      '',
      `- Capability: \`${exp.capability?.id}\` (${exp.capability?.version ?? 'unknown'})`,
      `- Context: ${exp.taskContext}`,
      `- Action: ${exp.actionDescription}`,
      `- Conclusion: ${exp.interpretationDescription}`,
      `- Verification: ${exp.verification?.checkerType ?? 'unknown'} (${exp.verification?.assertion ?? ''})`,
      '',
    ].join('\n');
    return {
      ok: true,
      installed: false,
      name,
      content,
      draft: {
        name,
        description: exp.interpretationDescription,
        sourceExperienceId: exp.id,
        verification: exp.verification,
      },
    };
  }

  _evaluateApplicabilityDomain(traceId, applicabilityDomain) {
    if (!this._traceInputFacts.has(traceId)) {
      return { status: 'unverifiable', reason: 'trace_input_facts_unavailable' };
    }
    return evaluateSingleDomainPredicate(this._traceInputFacts.get(traceId), applicabilityDomain);
  }

  dispose() {
    this._traceMap.clear();
    this._traceInputFacts.clear();
    this.experiences.clear();
    this.forgottenIds.clear();
    this.learningCache.clear();
    this.index.clear();
    this._indexDirty = false;
  }
}

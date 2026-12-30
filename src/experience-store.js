/**
 * Dual-Layer Experience Store.
 * Layer 1: Immutable objective execution traces (facts) with allowlisted structured diagnostics.
 * Layer 2: Mutable hypotheses / interpretations linked by provenance to trace IDs.
 * Never auto-promotes a single execution into a permanent rule, and never stores raw user text.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BM25Index } from './bm25.js';

const ALLOWED_STATUSES = new Set(['unverified_hypothesis', 'verified', 'refuted', 'superseded']);

function sanitizeToken(val, maxLen = 120) {
  if (val == null) return null;
  if (typeof val !== 'string') return null;
  return val.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen) || null;
}

function freezeTrace(trace) {
  return Object.freeze({
    ...trace,
    capability: Object.freeze({ ...trace.capability }),
  });
}

export class ExperienceStore {
  constructor({ storagePath = null } = {}) {
    this.storagePath = storagePath;
    this.traces = [];
    this.hypotheses = new Map();
    this.index = new BM25Index();
    if (this.storagePath) {
      this._loadFromDisk();
    }
  }

  _loadFromDisk() {
    let raw;
    try {
      raw = readFileSync(this.storagePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    const data = JSON.parse(raw);
    if (!Array.isArray(data.traces) || !Array.isArray(data.hypotheses)) {
      throw new Error(`Corrupt experience store at ${this.storagePath}: expected traces and hypotheses arrays.`);
    }
    this.traces = data.traces.map(freezeTrace);
    this.hypotheses.clear();
    for (const h of data.hypotheses) {
      const ids = h.evidence?.trace_ids;
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        !ids.every((id) => this.traces.some((t) => t.trace_id === id && t.capability.id === h.capability.id))
      ) {
        h.interpretation.status = 'unverified_hypothesis';
        h.evidence = { trace_ids: [], legacy_unlinked: true };
      }
      this.hypotheses.set(h.experience_id, h);
    }
    this._rebuildIndex();
  }

  _saveToDisk() {
    if (!this.storagePath) return;
    mkdirSync(dirname(this.storagePath), { recursive: true });
    const tmpPath = `${this.storagePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(
      tmpPath,
      JSON.stringify(
        {
          version: 2,
          traces: this.traces,
          hypotheses: [...this.hypotheses.values()],
        },
        null,
        2
      ),
      { encoding: 'utf8', mode: 0o600 }
    );
    renameSync(tmpPath, this.storagePath);
  }

  _rebuildIndex() {
    this.index.clear();
    for (const h of this.hypotheses.values()) {
      this.index.addDocument(
        h.experience_id,
        [
          { text: h.task_context, weight: 2.5 },
          { text: h.capability.id, weight: 3 },
          { text: h.action.description, weight: 1.5 },
          { text: h.observed_result.description, weight: 1.5 },
          { text: h.interpretation.description, weight: 2 },
        ],
        h
      );
    }
    this.index.build();
  }

  getRecentTraces(capabilityId, limit = 5) {
    if (limit <= 0) return [];
    const matched = [];
    for (let i = this.traces.length - 1; i >= 0 && matched.length < limit; i--) {
      if (this.traces[i].capability.id === capabilityId) {
        matched.push(this.traces[i]);
      }
    }
    return matched.reverse();
  }

  /**
   * Layer 1: Append an immutable factual execution trace.
   * Only allowlisted structured diagnostic fields are recorded; raw user text is never stored.
   */
  recordTrace({
    traceId = null,
    parentTraceId = null,
    capabilityId,
    version = '1.0.0',
    contractHash = null,
    action = '',
    observedResult = '',
    ok = true,
    delivered = true,
    executionOk = null,
    businessOk = null,
    stage = null,
    code = null,
    stepIndex = null,
    fieldPath = null,
    expectedType = null,
    actualType = null,
    retryable = null,
    executed = true,
    proposalHash = null,
    modelVersion = null,
  }) {
    const execOk = executionOk === null ? Boolean(ok) : Boolean(executionOk);
    const bizOk = businessOk === null ? Boolean(ok) : businessOk;
    const effectiveOk = execOk && bizOk !== false;

    const record = {
      trace_id: sanitizeToken(traceId, 64) ?? `tr_${randomUUID().slice(0, 12)}`,
      parent_trace_id: sanitizeToken(parentTraceId, 64),
      timestamp: new Date().toISOString(),
      capability: { id: capabilityId, version },
      contract_hash: sanitizeToken(contractHash, 32),
      action,
      observed_result: observedResult,
      ok: effectiveOk,
      delivered: Boolean(delivered),
      execution_ok: execOk,
      business_ok: bizOk,
      executed: Boolean(executed),
      model_version: modelVersion,
    };

    if (stage != null) record.stage = sanitizeToken(stage, 48);
    if (code != null) record.code = sanitizeToken(code, 64);
    if (Number.isInteger(stepIndex) && stepIndex >= 0) record.stepIndex = stepIndex;
    if (fieldPath != null) record.fieldPath = sanitizeToken(fieldPath, 120);
    if (expectedType != null) record.expectedType = sanitizeToken(expectedType, 80);
    if (actualType != null) record.actualType = sanitizeToken(actualType, 80);
    if (typeof retryable === 'boolean') record.retryable = retryable;
    if (proposalHash != null) record.proposalHash = sanitizeToken(proposalHash, 32);

    const trace = freezeTrace(record);
    this.traces.push(trace);
    this._saveToDisk();
    return trace;
  }

  /** Layer 2: Record a hypothesis linked to factual evidence. Always starts as unverified_hypothesis. */
  recordExperience({
    taskContext = '',
    capabilityId,
    capabilityVersion = '1.0.0',
    actionDescription = '',
    observedResultDescription = '',
    interpretationDescription = '',
    traceIds = [],
    applicabilityConditions = [],
    modelVersion = null,
  }) {
    if (
      !Array.isArray(traceIds) ||
      !traceIds.length ||
      traceIds.some((id) => !this.traces.some((t) => t.trace_id === id && t.capability.id === capabilityId))
    ) {
      throw new Error('Evidence must reference existing traceIds for this capability. Inspect depth=learning for trace IDs.');
    }
    const linked = this.traces.find((t) => t.trace_id === traceIds[0]);
    if (!traceIds.every((id) => this.traces.some((t) => t.trace_id === id && t.capability.version === linked.capability.version && t.contract_hash === linked.contract_hash))) {
      throw new Error('Cannot mix versions in one experience');
    }
    capabilityVersion = linked.capability.version;
    const id = `exp_${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const record = {
      experience_id: id,
      created_at: now,
      updated_at: now,
      task_context: taskContext,
      capability: { id: capabilityId, version: capabilityVersion },
      contract_hash: linked.contract_hash ?? null,
      action: { description: actionDescription },
      observed_result: { description: observedResultDescription, source: 'self_report' },
      interpretation: {
        description: interpretationDescription,
        status: 'unverified_hypothesis',
      },
      evidence: { trace_ids: [...traceIds] },
      applicability: { conditions: [...applicabilityConditions] },
      model_version: modelVersion,
    };

    this.hypotheses.set(id, record);
    this._rebuildIndex();
    this._saveToDisk();
    return structuredClone(record);
  }

  updateStatus(experienceId, status, note = '') {
    if (!ALLOWED_STATUSES.has(status)) {
      throw new Error(`Invalid experience status '${status}'`);
    }
    const rec = this.hypotheses.get(experienceId);
    if (!rec) return null;
    if (status === 'verified') {
      const matchedTraces = (rec.evidence?.trace_ids ?? [])
        .map((id) => this.traces.find((t) => t.trace_id === id && t.capability.id === rec.capability.id))
        .filter(Boolean);
      if (
        !matchedTraces.length ||
        matchedTraces.length !== (rec.evidence?.trace_ids?.length ?? 0) ||
        !matchedTraces.some((t) => t.executed !== false)
      ) {
        throw new Error('Cannot verify without matching executed trace evidence.');
      }
    }
    rec.interpretation.status = status;
    if (note) rec.interpretation.note = note;
    rec.updated_at = new Date().toISOString();
    this._saveToDisk();
    return structuredClone(rec);
  }

  deleteExperience(experienceId) {
    const ok = this.hypotheses.delete(experienceId);
    if (ok) {
      this._rebuildIndex();
      this._saveToDisk();
    }
    return ok;
  }

  query({ query = '', capabilityId, includeRefuted = false, limit = 6 } = {}) {
    const page = this.index.searchPage(query, {
      limit,
      offset: 0,
      filter: (h) => {
        if (capabilityId && h.capability.id !== capabilityId) return false;
        if (!includeRefuted && h.interpretation.status === 'refuted') return false;
        return true;
      },
    });
    return {
      note: 'observed_result.description 为记录者自述。请查阅 trace_ids 对应的执行状态，interpretation 是假说。',
      totalMatched: page.totalMatched,
      returned: page.returned,
      hasMore: page.hasMore,
      experiences: page.items.map(({ score, item }) => ({ score, ...structuredClone(item) })),
    };
  }

  /**
   * Refute an erroneous historical hypothesis by attaching contradicting executed trace evidence.
   */
  refuteWithCounterexample(experienceId, { counterexampleTraceId, note = '' }) {
    const rec = this.hypotheses.get(experienceId);
    if (!rec) return { ok: false, error: `Experience '${experienceId}' not found.` };
    const trace = this.traces.find(
      (t) => t.trace_id === counterexampleTraceId && t.capability.id === rec.capability.id
    );
    if (!trace) {
      return { ok: false, error: `Counterexample trace '${counterexampleTraceId}' not found for capability '${rec.capability.id}'.` };
    }
    if (trace.capability.version !== rec.capability.version || (trace.contract_hash??null) !== (rec.contract_hash??null)) {
      return {ok:false,code:'COUNTEREXAMPLE_CONTRACT_MISMATCH'};
    }
    if (trace.executed === false) {
      return { ok: false, error: `Counterexample trace '${counterexampleTraceId}' was not executed.` };
    }
    rec.interpretation.status = 'refuted';
    rec.interpretation.note = note || 'Refuted by contradicting runtime trace.';
    rec.evidence.counterexample_trace_ids = [
      ...new Set([...(rec.evidence.counterexample_trace_ids ?? []), counterexampleTraceId]),
    ];
    rec.updated_at = new Date().toISOString();
    this._saveToDisk();
    return { ok: true, experience: structuredClone(rec) };
  }

  /**
   * Export a verified experience hypothesis as a reviewable DSH SKILL.md draft (never auto-installed).
   */
  promoteToSkillDraft(experienceId) {
    const rec = this.hypotheses.get(experienceId);
    if (!rec) return { ok: false, error: `Experience '${experienceId}' not found.` };
    if (rec.interpretation.status !== 'verified') {
      return { ok: false, error: 'Only verified experiences can be promoted to a skill draft.' };
    }
    const cleanId = rec.capability.id.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'item';
    const slug = `exp-${cleanId}`;
    const content = [
      '---',
      `name: ${slug}`,
      `description: ${JSON.stringify(`Verified operational note for ${rec.capability.id} (${rec.capability.version})`)}`,
      '---',
      `# ${rec.capability.id} (${rec.capability.version})`,
      '',
      `- Task context: ${rec.task_context}`,
      `- Action: ${rec.action.description}`,
      `- Verified interpretation: ${rec.interpretation.description}`,
      `- Linked trace IDs: ${(rec.evidence?.trace_ids ?? []).join(', ')}`,
    ].join('\n');
    return { ok: true, name: slug, kind: 'skill_draft', installed: false, content };
  }
}

/**
 * Privacy-Preserving Root-Session Observability & Diagnostic Report (GIH-DSH v3.3, WP-F).
 *
 * - Bounded in-memory ring buffer (max 256 summary events) isolated per root session.
 * - Strict field allowlist: NEVER stores raw user text, hidden reasoning, file contents,
 *   local paths, tokens, raw queries, or full URLs.
 * - Querying `session_report` never mutates or increments report event counters.
 * - Respects `diagnostics: 'off'` cleanly.
 */

import { createHash } from 'node:crypto';

export const MAX_SESSION_REPORT_EVENTS = 256;

const SAFE_IDENT_RE = /^[a-zA-Z0-9_.:-]+$/;

const ALLOWED_OUTCOMES = new Set([
  'planned',
  'emitted',
  'declared',
  'registered',
  'hit',
  'miss',
  'suggested',
  'adopted',
  'rejected',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'unknown',
  'verified',
  'unverified',
  'skipped',
]);

const ALLOWED_EVIDENCE_LEVELS = new Set([
  'config_parsed',
  'runtime_loaded',
  'generated_attached',
  'host_declared',
  'host_observed',
  'source_observed',
  'independent_verified',
  'unknown',
]);

function sanitizeIdent(value, fallback, maxLen) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, maxLen);
  return trimmed && SAFE_IDENT_RE.test(trimmed) ? trimmed : fallback;
}

export function makeOpaqueAlias(prefix, rawId) {
  if (!rawId) return `${prefix}_unknown`;
  const h = createHash('sha256').update(String(rawId)).digest('hex').slice(0, 8);
  return `${prefix}_${h}`;
}

export class SessionReportBuffer {
  constructor({
    sessionId = null,
    agentId = null,
    diagnostics = 'summary',
    maxEvents = MAX_SESSION_REPORT_EVENTS,
  } = {}) {
    this.sessionId = sessionId;
    this.agentId = agentId;
    this.sessionAlias = makeOpaqueAlias('sess', sessionId ?? 'local');
    this.agentAlias = makeOpaqueAlias('agent', agentId ?? 'root');
    this.diagnostics = diagnostics === 'off' ? 'off' : 'summary';
    this.maxEvents = Math.max(16, Math.min(256, maxEvents));
    this.events = [];
    this._seq = 0;
    this.counters = {
      orientationPlanned: 0,
      orientationEmitted: 0,
      discoverCalls: 0,
      discoverHits: 0,
      discoverMisses: 0,
      suggestionsEmitted: 0,
      adoptionsObserved: 0,
      webSourcesObserved: 0,
      managedRunsStarted: 0,
      managedRunsCompleted: 0,
      managedRunsFailed: 0,
      verificationsPassed: 0,
      verificationsFailed: 0,
    };
  }

  bindSession(sessionId, agentId = sessionId) {
    if (sessionId) {
      this.sessionId = sessionId;
      this.sessionAlias = makeOpaqueAlias('sess', sessionId);
    }
    if (agentId) {
      this.agentId = agentId;
      this.agentAlias = makeOpaqueAlias('agent', agentId);
    }
  }

  /**
   * Append a strictly allowlisted summary event. Drops any non-allowlisted fields.
   */
  record({
    step = 0,
    kind = 'event',
    source = 'gih-dsh',
    outcome = 'unknown',
    evidenceLevel = 'unknown',
    callId = null,
    planId = null,
    revision = null,
    durationMs = null,
    reasonCode = null,
    count = null,
  } = {}) {
    if (this.diagnostics === 'off') return null;

    const safeKind = sanitizeIdent(kind, 'event', 48);
    const safeSource = sanitizeIdent(source, 'gih-dsh', 48);
    const safeOutcome = ALLOWED_OUTCOMES.has(outcome) ? outcome : 'unknown';
    const safeEvidence = ALLOWED_EVIDENCE_LEVELS.has(evidenceLevel) ? evidenceLevel : 'unknown';
    const safeReason = reasonCode != null ? sanitizeIdent(reasonCode, null, 64) : null;

    const entry = {
      seq: ++this._seq,
      sessionAlias: this.sessionAlias,
      agentAlias: this.agentAlias,
      step: Number.isInteger(step) && step >= 0 ? step : 0,
      kind: safeKind,
      source: safeSource,
      outcome: safeOutcome,
      observedAt: Date.now(),
      evidenceLevel: safeEvidence,
      ...(callId ? { callAlias: makeOpaqueAlias('call', callId) } : {}),
      ...(planId ? { planAlias: makeOpaqueAlias('plan', planId) } : {}),
      ...(Number.isInteger(revision) ? { revision } : {}),
      ...(typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
        ? { durationMs: Math.round(durationMs) }
        : {}),
      ...(safeReason ? { reasonCode: safeReason } : {}),
      ...(typeof count === 'number' && Number.isFinite(count) ? { count } : {}),
    };

    if (this.events.length >= this.maxEvents) {
      this.events.shift();
    }
    this.events.push(entry);

    if (safeKind === 'orientation' && safeOutcome === 'planned') this.counters.orientationPlanned += 1;
    else if (safeKind === 'orientation' && safeOutcome === 'emitted') this.counters.orientationEmitted += 1;
    else if (safeKind === 'discover') {
      this.counters.discoverCalls += 1;
      if (safeOutcome === 'hit') this.counters.discoverHits += 1;
      else if (safeOutcome === 'miss') this.counters.discoverMisses += 1;
    } else if (safeKind === 'suggestion' && safeOutcome === 'suggested') {
      this.counters.suggestionsEmitted += typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 1;
    } else if (safeKind === 'suggestion' && safeOutcome === 'adopted') this.counters.adoptionsObserved += 1;
    else if (safeKind === 'web_source' && (safeOutcome === 'hit' || safeOutcome === 'succeeded')) {
      this.counters.webSourcesObserved += 1;
    } else if (safeKind === 'managed_run' && safeOutcome === 'running') this.counters.managedRunsStarted += 1;
    else if (safeKind === 'managed_run' && safeOutcome === 'succeeded') this.counters.managedRunsCompleted += 1;
    else if (safeKind === 'managed_run' && safeOutcome === 'failed') this.counters.managedRunsFailed += 1;
    else if (safeKind === 'verification' && safeOutcome === 'verified') this.counters.verificationsPassed += 1;
    else if (safeKind === 'verification' && safeOutcome === 'unverified') this.counters.verificationsFailed += 1;

    return entry;
  }

  /**
   * Read-only report query. Never increments seq, never mutates counters, never exposes
   * another session's data.
   */
  getReport({
    afterSeq = 0,
    limit = 32,
    effectiveSnapshot = null,
    workBatchSummary = null,
    qualifiedTiming = null,
    observedSourcesCount = 0,
    gihSkillsRegistered = [],
  } = {}) {
    if (this.diagnostics === 'off') {
      return {
        ok: true,
        diagnostics: 'off',
        available: false,
        sessionAlias: this.sessionAlias,
        note: '会话诊断摘要已关闭（diagnostics=off）。',
      };
    }

    const safeAfter = Number.isInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;
    const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(100, limit)) : 32;
    const filtered = this.events.filter((e) => e.seq > safeAfter).slice(0, safeLimit);

    return {
      ok: true,
      diagnostics: 'summary',
      available: true,
      sessionAlias: this.sessionAlias,
      agentAlias: this.agentAlias,
      latestSeq: this._seq,
      effectiveSnapshot: effectiveSnapshot
        ? {
            mode: effectiveSnapshot.mode,
            preference: effectiveSnapshot.preference,
            objectives: [...(effectiveSnapshot.objectives ?? [])],
            orientation: effectiveSnapshot.orientation,
            entryTools: [...(effectiveSnapshot.entryTools ?? [])],
            configRevision: effectiveSnapshot.configRevision,
          }
        : null,
      attribution: {
        gihOwnedSkills: [...gihSkillsRegistered],
        thirdPartySkillsExcluded: true,
        adoptionEvidence: this.counters.adoptionsObserved > 0 ? 'explicit_tool_call' : 'unknown',
      },
      counters: { ...this.counters, observedSourcesCount },
      budget: workBatchSummary ?? { occupancy: null, metering: { costMetered: false } },
      timing: qualifiedTiming
        ? {
            firstPreviewMs: qualifiedTiming.firstPreviewMs ?? null,
            firstQualifiedDeliveryMs: qualifiedTiming.firstQualifiedDeliveryMs ?? null,
            finalMs: qualifiedTiming.finalMs ?? null,
            complete: Boolean(qualifiedTiming.complete),
          }
        : {
            firstPreviewMs: null,
            firstQualifiedDeliveryMs: null,
            finalMs: null,
            complete: false,
          },
      events: filtered,
    };
  }

  dispose() {
    this.events.length = 0;
  }
}

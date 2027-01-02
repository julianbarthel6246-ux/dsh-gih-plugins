/**
 * Unified Runtime Effectiveness & Diagnostics Status Snapshot (GIH-DSH v3.4, W5).
 *
 * Aligns strictly with `contracts/status.example.json`:
 * - Bounded 256-entry ring buffer per root (`traceTruncated: true` on overflow).
 * - Strict privacy allowlist: never stores raw prompts, file contents, absolute paths, or secrets.
 * - Explicitly separates:
 *   1. What GIH actually did (prepared orientation, linked runs, admission decisions, hints, memory).
 *   2. What the model did next (GIH tool calls, native calls).
 *   3. Coverage boundaries (covered vs `not_covered` channels like `shell`/`remote`).
 *   4. What causality cannot be determined (`adapterSaw`, `adoption`, `billedExtraTokens`, `effectOnQuality`).
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const DEFAULT_PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
})();

export const DIAGNOSTICS_VERSION = 1;
export const MAX_TRACE_ENTRIES = 256;

const ALLOWED_DECISIONS = new Set(['allowed', 'denied', 'observed', 'emitted', 'recalled', 'unknown']);
const ALLOWED_EVIDENCE = new Set([
  'guard_denied',
  'dispatch_aborted',
  'observation_only',
  'host_observed',
  'runtime_loaded',
  'unavailable',
  'unknown',
]);

function makeShortAlias(prefix, rawId) {
  if (!rawId) return `${prefix}00`;
  const h = createHash('sha256').update(String(rawId)).digest('hex').slice(0, 8);
  return `${prefix}_${h}`;
}

export class RuntimeStatusTracker {
  constructor({ enabled = true, maxEntries = MAX_TRACE_ENTRIES } = {}) {
    this.enabled = Boolean(enabled);
    this.maxEntries = Math.max(16, Math.min(256, maxEntries));
    this.roots = new Map(); // rootId -> { originMs, seq, truncated, interventions, gihToolCalls, orientationPrepared, actorAliases, actorCounter }
  }

  _stateFor(rootId) {
    const key = String(rootId ?? 'default');
    let st = this.roots.get(key);
    if (!st) {
      st = {
        originMs: Date.now(),
        seq: 0,
        truncated: false,
        interventions: [],
        gihToolCalls: 0,
        nativeToolCalls: 0,
        orientationPrepared: false,
        actorAliases: new Map(),
        actorCounter: 0,
        rootAlias: makeShortAlias('r', key),
      };
      this.roots.set(key, st);
    }
    return st;
  }

  _actorAlias(st, actorId) {
    const raw = String(actorId ?? 'unknown');
    if (st.actorAliases.has(raw)) return st.actorAliases.get(raw);
    st.actorCounter += 1;
    const alias = `a${String(st.actorCounter).padStart(2, '0')}`;
    st.actorAliases.set(raw, alias);
    return alias;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  recordOrientationPrepared(rootId) {
    const st = this._stateFor(rootId);
    st.orientationPrepared = true;
  }

  recordGihToolCall(rootId) {
    const st = this._stateFor(rootId);
    st.gihToolCalls += 1;
  }

  recordNativeToolCall(rootId) {
    const st = this._stateFor(rootId);
    st.nativeToolCalls += 1;
  }

  recordIntervention(rootId, entry = {}) {
    if (!this.enabled) return null;
    const st = this._stateFor(rootId);
    const seq = ++st.seq;
    const ts = typeof entry.ts === 'number' && Number.isFinite(entry.ts) ? entry.ts : Date.now();
    const record = {
      seq,
      offsetMs: Math.max(0, Math.round(ts - st.originMs)),
      kind: typeof entry.kind === 'string' ? entry.kind.slice(0, 32) : 'event',
      source: typeof entry.source === 'string' ? entry.source.slice(0, 48) : 'unknown',
      actorAlias: this._actorAlias(st, entry.actor),
      decision: ALLOWED_DECISIONS.has(entry.decision) ? entry.decision : 'unknown',
      ...(entry.code ? { code: String(entry.code).slice(0, 48) } : {}),
      evidence: ALLOWED_EVIDENCE.has(entry.evidence) ? entry.evidence : 'unknown',
    };
    st.interventions.push(record);
    if (st.interventions.length > this.maxEntries) {
      st.interventions.shift();
      st.truncated = true;
    }
    return record;
  }

  buildSnapshot({
    rootId,
    pluginVersion = DEFAULT_PLUGIN_VERSION,
    hostVersion = null,
    epoch = 1,
    mode = 'guided',
    resourcePreference = 'balanced',
    requested = 'observe',
    effective = 'observe',
    coverage = null,
    nativeRuns = null,
    memory = 'off',
    firstQualifiedMs = null,
    toolNaming = null,
    hints = [],
    tokenPressure = null,
    mcpServers = [],
    teamEnabled = false,
  } = {}) {
    const st = this._stateFor(rootId);
    const safeCoverage = coverage ?? {
      write: 'not_covered',
      edit: 'not_covered',
      apply_patch: 'not_covered',
      subagent: 'not_covered',
      shell: 'not_covered',
      remote: 'not_covered',
    };
    const safeRuns = nativeRuns ?? {
      started: 0,
      linkedDispatch: 0,
      linkedReservedTask: 0,
      unknown: 0,
      ended: 0,
      accepted: 0,
    };

    return {
      diagnosticsVersion: DIAGNOSTICS_VERSION,
      plugin: pluginVersion,
      host: hostVersion ?? 'unknown',
      rootAlias: st.rootAlias,
      epoch,
      mode,
      resourcePreference,
      requested,
      effective,
      coverage: { ...safeCoverage },
      orientation: {
        prepared: Boolean(st.orientationPrepared),
        adapterSaw: null,
        adoption: null,
      },
      gihToolCalls: st.gihToolCalls,
      nativeRuns: { ...safeRuns },
      interventions: st.interventions.map((x) => ({ ...x })),
      memory,
      traceTruncated: st.truncated,
      billedExtraTokens: null,
      firstQualifiedMs: typeof firstQualifiedMs === 'number' && Number.isFinite(firstQualifiedMs) ? firstQualifiedMs : null,
      effectOnQuality: null,
      ...(toolNaming ? { toolNaming } : {}),
      ...(Array.isArray(hints) && hints.length > 0 ? { hints: hints.slice(-8) } : {}),
      ...(tokenPressure ? { tokenPressure } : {}),
      ...(Array.isArray(mcpServers) && mcpServers.length > 0 ? { mcpServers } : {}),
      ...(teamEnabled ? { teamEnabled: true } : {}),
    };
  }

  disposeRoot(rootId) {
    this.roots.delete(String(rootId ?? ''));
  }

  dispose() {
    this.roots.clear();
  }
}

/**
 * Format a concise human-readable effectiveness report separating observed facts,
 * coverage boundaries, and unknown causality.
 */
export function formatHumanStatus(snap) {
  if (!snap || typeof snap !== 'object') return 'GIH-DSH status unavailable.';
  const lines = [
    `GIH-DSH ${snap.plugin} (host: ${snap.host}, root: ${snap.rootAlias}, epoch: ${snap.epoch})`,
    `Mode: ${snap.mode} · ${snap.resourcePreference} | runtimeIntegration: requested=${snap.requested} effective=${snap.effective} | memory=${snap.memory}`,
    `Coverage: write=${snap.coverage.write}, edit=${snap.coverage.edit}, apply_patch=${snap.coverage.apply_patch}, subagent=${snap.coverage.subagent}, shell=${snap.coverage.shell}, remote=${snap.coverage.remote}`,
    `What GIH did: orientation.prepared=${snap.orientation.prepared}, interventions=${snap.interventions.length}${snap.traceTruncated ? ' (truncated)' : ''}, linkedDispatch=${snap.nativeRuns.linkedDispatch}, linkedReservedTask=${snap.nativeRuns.linkedReservedTask}, unknownRuns=${snap.nativeRuns.unknown}`,
    `What happened next: gihToolCalls=${snap.gihToolCalls}, nativeRuns started=${snap.nativeRuns.started}/ended=${snap.nativeRuns.ended}/accepted=${snap.nativeRuns.accepted}`,
  ];
  if (snap.interventions.length > 0) {
    const recent = snap.interventions.slice(-5);
    lines.push('Recent interventions:');
    for (const iv of recent) {
      lines.push(`  - #${iv.seq} +${iv.offsetMs}ms ${iv.kind} ${iv.source} [${iv.actorAlias}] -> ${iv.decision}${iv.code ? ` (${iv.code})` : ''} [${iv.evidence}]`);
    }
  }
  lines.push(
    `Unknown / cannot determine causality: adapterSaw=${snap.orientation.adapterSaw ?? 'unknown'}, adoption=${snap.orientation.adoption ?? 'unknown'}, billedExtraTokens=${snap.billedExtraTokens ?? 'unknown'}, effectOnQuality=${snap.effectOnQuality ?? 'unknown'}`
  );
  return lines.join('\n');
}

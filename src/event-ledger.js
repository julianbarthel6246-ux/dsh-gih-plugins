import { canonicalize } from './canonicalize.js';
/**
 * Append-Only Event Sourcing Ledger (Zero-Dependency ESM).
 * Provides tamper-evident auditability via canonical SHA-256 hash chaining,
 * monotonic sequence numbers, deep-frozen immutable records,
 * and optional JSONL disk persistence.
 */

import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const GENESIS_HASH = '0'.repeat(64);

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function computeEventHash({ seq, ts, type, actor, correlationId, payload, prevHash }) {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize({ seq, ts, type, actor, correlationId, payload, prevHash })))
    .digest('hex');
}

function parseTimestamp(value, label) {
  if (value === undefined || value === null) return null;
  const ms = new Date(value).getTime();
  if (Number.isNaN(ms)) {
    throw new RangeError(`EventLedger.query received invalid "${label}" timestamp: ${value}`);
  }
  return ms;
}

export class EventLedger {
  constructor({ storagePath = null, autoLoad = true } = {}) {
    this.storagePath = storagePath;
    this._events = [];
    this._lastSeq = 0;
    this._lastHash = GENESIS_HASH;
    this._dirReady = false;

    if (this.storagePath && autoLoad) {
      this._loadFromDisk();
    }
  }

  get size() {
    return this._events.length;
  }

  _loadFromDisk() {
    let raw;
    try {
      raw = readFileSync(this.storagePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }

    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parsed = JSON.parse(line);
      const frozen = deepFreeze({
        seq: parsed.seq,
        ts: parsed.ts,
        type: parsed.type,
        actor: parsed.actor,
        correlationId: parsed.correlationId ?? null,
        payload: parsed.payload ?? {},
        prevHash: parsed.prevHash,
        hash: parsed.hash,
      });
      this._events.push(frozen);
      if (frozen.seq >= this._lastSeq) {
        this._lastSeq = frozen.seq;
        this._lastHash = frozen.hash;
      }
    }
  }

  append({ type, actor = 'system', payload = {}, correlationId = null } = {}) {
    if (!type || typeof type !== 'string') {
      throw new Error('EventLedger.append requires a non-empty string "type".');
    }

    const seq = this._lastSeq + 1;
    const ts = new Date().toISOString();
    const safePayload = JSON.parse(JSON.stringify(payload));
    const normalizedCorrelationId = correlationId ?? null;
    const prevHash = this._lastHash;
    const hash = computeEventHash({
      seq,
      ts,
      type,
      actor,
      correlationId: normalizedCorrelationId,
      payload: safePayload,
      prevHash,
    });

    const record = deepFreeze({
      seq,
      ts,
      type,
      actor,
      correlationId: normalizedCorrelationId,
      payload: safePayload,
      prevHash,
      hash,
    });

    if (this.storagePath) {
      if (!this._dirReady) {
        mkdirSync(dirname(this.storagePath), { recursive: true });
        this._dirReady = true;
      }
      appendFileSync(this.storagePath, `${JSON.stringify(record)}\n`, 'utf8');
    }

    this._events.push(record);
    this._lastSeq = seq;
    this._lastHash = hash;
    return record;
  }

  query({ type, actor, correlationId, since, until, limit } = {}) {
    const sinceMs = parseTimestamp(since, 'since');
    const untilMs = parseTimestamp(until, 'until');

    const results = this._events.filter((ev) => {
      if (type && ev.type !== type) return false;
      if (actor && ev.actor !== actor) return false;
      if (correlationId != null && ev.correlationId !== correlationId) return false;
      if (sinceMs !== null || untilMs !== null) {
        const tsMs = new Date(ev.ts).getTime();
        if (sinceMs !== null && tsMs < sinceMs) return false;
        if (untilMs !== null && tsMs > untilMs) return false;
      }
      return true;
    });

    if (limit !== undefined) {
      if (!Number.isInteger(limit) || limit <= 0) return [];
      return results.slice(-limit);
    }
    return results;
  }

  replay(reducer, initialState) {
    return this._events.reduce(reducer, initialState);
  }

  getTimeline(correlationId) {
    if (correlationId == null) return [];
    return this._events.filter((ev) => ev.correlationId === correlationId);
  }

  verifyChain() {
    let expectedPrev = GENESIS_HASH;
    for (let i = 0; i < this._events.length; i += 1) {
      const ev = this._events[i];
      if (ev.seq !== i + 1) {
        return {
          valid: false,
          brokenAtSeq: ev.seq,
          reason: `seq mismatch at index ${i}: expected ${i + 1}, got ${ev.seq}`,
        };
      }
      if (ev.prevHash !== expectedPrev) {
        return {
          valid: false,
          brokenAtSeq: ev.seq,
          reason: `prevHash mismatch at seq ${ev.seq}`,
        };
      }
      const recomputed = computeEventHash(ev);
      if (ev.hash !== recomputed) {
        return {
          valid: false,
          brokenAtSeq: ev.seq,
          reason: `hash mismatch at seq ${ev.seq}`,
        };
      }
      expectedPrev = ev.hash;
    }
    return { valid: true, brokenAtSeq: null, reason: null };
  }

  exportJsonl() {
    return this._events.map((ev) => JSON.stringify(ev)).join('\n');
  }

  stats() {
    const types = Object.create(null);
    const actors = Object.create(null);
    for (const ev of this._events) {
      types[ev.type] = (types[ev.type] ?? 0) + 1;
      actors[ev.actor] = (actors[ev.actor] ?? 0) + 1;
    }
    return {
      totalEvents: this._events.length,
      lastSeq: this._lastSeq,
      lastHash: this._lastHash,
      types: { ...types },
      actors: { ...actors },
      firstTs: this._events[0]?.ts ?? null,
      lastTs: this._events.at(-1)?.ts ?? null,
      chainValid: this.verifyChain().valid,
      storagePath: this.storagePath,
    };
  }
}

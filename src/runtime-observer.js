/**
 * Runtime Observer & Telemetry Collector.
 * Tracks capability invocations, latency, errors, and organizational topology changes
 * for DSH DevTools and local debugging without uploading user data.
 */

export class RuntimeObserver {
  constructor({ maxEvents = 1000 } = {}) {
    this.maxEvents = maxEvents;
    this.events = [];
    this._nextSeq = 1;
    this.toolStats = new Map(); // name -> { calls, errors, totalMs }
    this.startedAt = new Date().toISOString();
  }

  recordEvent(type, payload = {}) {
    if (this.maxEvents <= 0) return;
    this.events.push({
      seq: this._nextSeq++,
      ts: new Date().toISOString(),
      type,
      payload: structuredClone(payload),
    });
    if (this.events.length > this.maxEvents) {
      this.events.shift();
    }
  }

  recordToolCall({ name, ok = true, durationMs = 0 }) {
    if (!Number.isFinite(durationMs) || durationMs < 0) {
      throw new RangeError(`durationMs must be a non-negative finite number, got ${durationMs}`);
    }
    const stat = this.toolStats.get(name) ?? { calls: 0, errors: 0, totalMs: 0 };
    stat.calls += 1;
    if (!ok) stat.errors += 1;
    stat.totalMs += durationMs;
    this.toolStats.set(name, stat);
    this.recordEvent('tool/call', { name, ok, durationMs });
  }

  getSnapshot() {
    const tools = {};
    for (const [name, stat] of this.toolStats.entries()) {
      tools[name] = {
        ...stat,
        avgMs: Number((stat.totalMs / stat.calls).toFixed(2)),
      };
    }
    return {
      startedAt: this.startedAt,
      eventCount: this.events.length,
      tools,
      recentEvents: this.events.slice(-20).map((ev) => structuredClone(ev)),
    };
  }
}

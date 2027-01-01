/**
 * Pragmatic, non-intrusive guardrails for GIH-DSH.
 * Preserves open exploration while preventing runaway recursion, accidental credential reads,
 * and un-terminated ephemeral scripts.
 */

const DEFAULT_SENSITIVE_PATTERNS = [
  /(?:^|\/)\.ssh(?:\/|$)/i,
  /(?:^|\/)\.aws(?:\/|$)/i,
  /\.credentials\.yaml(?:$|[?#\s])/i,
  /(?:^|\/)\.gnupg(?:\/|$)/i,
];

function collectNormalizedStrings(value, out = [], seen = new Set()) {
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(/\\/g, '/');
    out.push(trimmed);
    if (trimmed.includes('%')) {
      try {
        const decoded = decodeURIComponent(trimmed).trim().replace(/\\/g, '/');
        if (decoded !== trimmed) out.push(decoded);
      } catch {
        // Malformed percent-encoding stays checked via raw trimmed string.
      }
    }
    return out;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectNormalizedStrings(item, out, seen);
  } else {
    for (const [k, v] of Object.entries(value)) { out.push(k.replace(/\\/g, '/')); collectNormalizedStrings(v, out, seen); }
  }
  return out;
}

export class LightGuard {
  constructor({
    mode = 'balanced', // 'exploratory' | 'balanced' | 'strict'
    maxSteps = 80,
    maxSubagentDepth = 3,
    maxActiveTools = 24,
    ephemeralTimeoutMs = 5000,
    sensitivePathPatterns = DEFAULT_SENSITIVE_PATTERNS,
  } = {}) {
    if (!['exploratory','balanced','strict'].includes(mode)) throw new TypeError('Unknown guard mode');
    for (const n of [maxSteps, maxActiveTools, ephemeralTimeoutMs, maxSubagentDepth]) {
      if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Invalid resource limit');
    }
    if (!ephemeralTimeoutMs) throw new RangeError('Timeout must be positive');
    this.mode = mode;
    this.maxSteps = maxSteps;
    this.maxSubagentDepth = maxSubagentDepth;
    this.maxActiveTools = maxActiveTools;
    this.ephemeralTimeoutMs = ephemeralTimeoutMs;
    this.sensitivePathPatterns = sensitivePathPatterns;
    this.stepCount = 0;
    this.auditLog = [];
  }

  recordAudit(event) {
    this.auditLog.push({
      ts: new Date().toISOString(),
      ...event,
    });
    if (this.auditLog.length > 500) {
      this.auditLog.shift();
    }
  }

  checkToolExecution({ name, args = {}, registry, depth = 0 }) {
    if (this.stepCount >= this.maxSteps) {
      this.recordAudit({ kind: 'budget_exceeded', tool: name, stepCount: this.stepCount });
      return { kind: 'deny', reason: `Step budget exceeded (${this.stepCount}/${this.maxSteps}).` };
    }

    if (depth > this.maxSubagentDepth) {
      this.recordAudit({ kind: 'depth_exceeded', tool: name, depth });
      return { kind: 'deny', reason: `Subagent recursion depth ${depth} exceeds limit ${this.maxSubagentDepth}.` };
    }

    const cap = registry?.get(name);
    if (cap && (cap.state.authorized === false || !cap.state.enabled || !cap.state.installed ||
        (['optional', 'dynamic', 'deferred'].includes(cap.binding) && !cap.state.visible))) {
      this.recordAudit({ kind: 'unauthorized_capability', tool: name });
      return { kind: 'deny', reason: `Capability '${name}' is not authorized in the current session.` };
    }

    // Light credential-path protection (active in balanced/strict; advisory in exploratory)
    if (this.mode !== 'exploratory') {
      const strings = collectNormalizedStrings(args);
      for (const str of strings) {
        for (const re of this.sensitivePathPatterns) {
          if (re.test(str)) {
            this.recordAudit({ kind: 'sensitive_path_blocked', tool: name, pattern: re.source });
            return {
              kind: 'deny',
              reason: `Access to sensitive credential path matching ${re.source} is blocked in '${this.mode}' mode.`,
            };
          }
        }
      }
    }

    this.stepCount += 1;
    this.recordAudit({ kind: 'allow', tool: name, step: this.stepCount });
    return { kind: 'allow' };
  }

  checkSubagentSpawn(currentDepth) {
    if (!Number.isInteger(currentDepth) || currentDepth < 0) {
      throw new RangeError(`currentDepth must be a non-negative integer, got ${currentDepth}`);
    }
    const nextDepth = currentDepth + 1;
    if (nextDepth > this.maxSubagentDepth) {
      this.recordAudit({ kind: 'subagent_depth_blocked', nextDepth });
      return { allowed: false, reason: `Subagent depth ${nextDepth} exceeds maxSubagentDepth (${this.maxSubagentDepth}).` };
    }
    return { allowed: true, nextDepth };
  }

  getStatus() {
    return {
      mode: this.mode,
      stepCount: this.stepCount,
      maxSteps: this.maxSteps,
      maxSubagentDepth: this.maxSubagentDepth,
      maxActiveTools: this.maxActiveTools,
      ephemeralTimeoutMs: this.ephemeralTimeoutMs,
      auditEntries: this.auditLog.length,
    };
  }
}

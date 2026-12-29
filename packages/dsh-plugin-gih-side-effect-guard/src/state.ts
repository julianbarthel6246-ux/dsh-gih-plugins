import { createHash } from 'node:crypto';

/** Tri-state classification of a tracked side-effect tool call. */
export type SideEffectState =
  | 'CONFIRMED_APPLIED'
  | 'CONFIRMED_NOT_APPLIED'
  | 'UNKNOWN_OR_PARTIAL';

/** One tracked side-effect entry keyed by canonical call signature or explicit idempotency key. */
export interface SideEffectRecord {
  readonly key: string;
  readonly toolName: string;
  readonly state: SideEffectState;
  readonly callId: string;
  readonly updatedAt: number;
  /** Monotonic causal sequence at which this lock was recorded (prevents same-batch parallel reads from clearing it). */
  readonly createdSeq: number;
  readonly reason?: string;
  readonly reconciledBy?: string;
}

/** Configuration governing classification and lock expiration. */
export interface SideEffectTrackerOptions {
  readonly guardedTools: readonly string[];
  readonly readonlyTools: readonly string[];
  readonly reconcileTools: readonly string[];
  readonly blockAppliedDuplicates: boolean;
  readonly lockTtlMs: number;
  readonly treatUnknownErrorsAsAmbiguous: boolean;
}

export const DEFAULT_GUARDED_TOOLS: readonly string[] = [
  'bash',
  'pwsh',
  'write',
  'edit',
  'str_replace_editor',
  'apply_patch',
  'delete*',
  'create*',
  'update*',
  'post*',
  'put*',
  'send*',
  'submit*',
  'deploy*',
  'mcp_*',
];

export const DEFAULT_READONLY_TOOLS: readonly string[] = [
  'read',
  'glob',
  'grep',
  'list_dir',
  'web_search',
  'web_fetch',
  'skill',
  'job_list',
  'job_output',
  'cordis_inspect',
  'gih_watch',
  'gih_unwatch',
];

export const DEFAULT_RECONCILE_TOOLS: readonly string[] = [
  'read',
  'glob',
  'grep',
  'list_dir',
  'web_fetch',
  'job_list',
  'job_output',
];

const PRE_DISPATCH_ERROR_CODES = new Set([
  'ABORTED_BEFORE_DISPATCH',
  'APPROVAL_REJECTED',
  'APPROVAL_CANCELLED',
  'APPROVAL_UNAVAILABLE',
  'SIDE_EFFECT_RETRY_BLOCKED',
  'INVALID_ARGS',
  'UNKNOWN_TOOL',
  'HOST_UNSUPPORTED',
  'HOST_UNAVAILABLE',
]);

const AMBIGUOUS_ERROR_CODES = new Set([
  'TOOL_TIMEOUT',
  'ABORTED',
  'TOOL_OUTCOME_UNKNOWN',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'NETWORK_ERROR',
  'TIMEOUT',
]);

const AMBIGUOUS_MESSAGE_RE =
  /\b(tool_timeout|timed out|request timeout|network timeout|operation timeout|outcome unknown|socket hang up|econnreset|etimedout|epipe|connection reset|network error|aborted after dispatch)\b/i;

/** Convert a simple `*`-wildcard pattern into an anchored RegExp. */
export function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
  return new RegExp(`^${escaped.replaceAll('*', '.*')}$`, 'i');
}

/** Deterministic deep key-sorted JSON value for canonical argument hashing (cycle-safe & BigInt-safe). */
export function sortJsonValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'bigint') return `bigint:${value.toString()}`;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => sortJsonValue(item, seen));
    }
    const rec = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort()) {
      out[k] = sortJsonValue(rec[k], seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/** Extract an explicit caller-provided idempotency key from tool arguments when present. */
export function extractIdempotencyKey(args: unknown): string | undefined {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const rec = args as Record<string, unknown>;
  for (const field of ['idempotency_key', 'idempotencyKey', 'request_id', 'requestId']) {
    const val = rec[field];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

/** Extract a short stable fingerprint for `(toolName, canonicalArgs | idempotencyKey)`. */
export function computeCallLockKey(toolName: string, args: unknown): string {
  const explicit = extractIdempotencyKey(args);
  if (explicit !== undefined) {
    const digest = createHash('sha256').update(`${toolName}:idem:${explicit}`).digest('hex').slice(0, 12);
    return `${toolName}:idem:${digest}`;
  }
  const canonical = JSON.stringify(sortJsonValue(args ?? null));
  const digest = createHash('sha256').update(`${toolName}:${canonical}`).digest('hex').slice(0, 12);
  return `${toolName}:${digest}`;
}

/** Outcome metadata inspected during tri-state classification. */
export interface ToolOutcomeInfo {
  readonly isError: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

/** Classify a completed side-effecting tool outcome into the tri-state lattice. */
export function classifySideEffectOutcome(
  outcome: ToolOutcomeInfo,
  treatUnknownErrorsAsAmbiguous = false,
): SideEffectState {
  if (!outcome.isError) return 'CONFIRMED_APPLIED';
  const code = outcome.errorCode?.toUpperCase() ?? '';
  if (PRE_DISPATCH_ERROR_CODES.has(code)) return 'CONFIRMED_NOT_APPLIED';
  if (AMBIGUOUS_ERROR_CODES.has(code)) return 'UNKNOWN_OR_PARTIAL';
  if (outcome.errorMessage && AMBIGUOUS_MESSAGE_RE.test(outcome.errorMessage)) {
    return 'UNKNOWN_OR_PARTIAL';
  }
  return treatUnknownErrorsAsAmbiguous ? 'UNKNOWN_OR_PARTIAL' : 'CONFIRMED_NOT_APPLIED';
}

/** Per-agent tri-state side-effect tracker with TTL expiration and causal reconciliation clearing. */
export class SideEffectTracker {
  private readonly records = new Map<string, SideEffectRecord>();
  private readonly dispatchSeqByCallId = new Map<string, number>();
  private readonly guardedMatchers: readonly RegExp[];
  private readonly readonlyMatchers: readonly RegExp[];
  private readonly reconcileMatchers: readonly RegExp[];
  private readonly options: SideEffectTrackerOptions;
  private seq = 0;

  constructor(options: SideEffectTrackerOptions) {
    this.options = options;
    this.guardedMatchers = options.guardedTools.map(wildcardToRegExp);
    this.readonlyMatchers = options.readonlyTools.map(wildcardToRegExp);
    this.reconcileMatchers = options.reconcileTools.map(wildcardToRegExp);
  }

  /** Record causal dispatch order for a call so same-batch parallel reads cannot reconcile locks created later. */
  noteDispatch(callId: string): number {
    const s = ++this.seq;
    this.dispatchSeqByCallId.set(callId, s);
    return s;
  }

  /** Whether a tool name is read-only / explicitly exempt from side-effect locking. */
  isReadonlyTool(toolName: string): boolean {
    return this.readonlyMatchers.some((re) => re.test(toolName));
  }

  /** Whether a successful call to this tool reconciles active UNKNOWN_OR_PARTIAL locks. */
  isReconcileTool(toolName: string): boolean {
    return this.reconcileMatchers.some((re) => re.test(toolName));
  }

  /** Whether a tool is subject to tri-state side-effect tracking and duplicate-retry guarding. */
  isGuardedTool(toolName: string): boolean {
    if (this.isReadonlyTool(toolName)) return false;
    return this.guardedMatchers.some((re) => re.test(toolName));
  }

  /** Evict expired lock records lazily using wall-clock timestamp `now`. */
  pruneExpired(now: number): void {
    if (this.options.lockTtlMs <= 0) return;
    for (const [key, rec] of this.records.entries()) {
      if (now - rec.updatedAt > this.options.lockTtlMs) {
        this.records.delete(key);
      }
    }
  }

  /** Check whether an incoming call should be blocked fail-closed before dispatch. */
  checkBeforeDispatch(
    toolName: string,
    args: unknown,
    now = Date.now(),
  ): { blocked: false } | { blocked: true; record: SideEffectRecord; recoveryHint: string } {
    if (!this.isGuardedTool(toolName)) return { blocked: false };
    this.pruneExpired(now);
    const key = computeCallLockKey(toolName, args);
    const existing = this.records.get(key);
    if (!existing) return { blocked: false };

    const shouldBlock =
      existing.state === 'UNKNOWN_OR_PARTIAL' ||
      (this.options.blockAppliedDuplicates && existing.state === 'CONFIRMED_APPLIED');

    if (!shouldBlock) return { blocked: false };

    const reconcileList = this.options.reconcileTools.slice(0, 5).join(', ');
    const recoveryHint =
      existing.state === 'UNKNOWN_OR_PARTIAL'
        ? `Previous call "${toolName}" (id=${key}) ended in UNKNOWN_OR_PARTIAL (${existing.reason ?? 'ambiguous failure'}). Blind retry blocked fail-closed. Reconcile state first using a read/status check (${reconcileList}) before retrying, or supply a fresh idempotency_key if supported by this tool.`
        : `Call "${toolName}" (id=${key}) is already CONFIRMED_APPLIED. Blind duplicate blocked fail-closed. Verify current state (${reconcileList}) or supply a fresh idempotency_key if supported by this tool.`;

    return { blocked: true, record: existing, recoveryHint };
  }

  /** Observe a completed tool result, updating tri-state locks or clearing via causal reconciliation. */
  observeResult(
    toolName: string,
    args: unknown,
    callId: string,
    outcome: ToolOutcomeInfo,
    now = Date.now(),
  ): {
    kind: 'none' | 'updated' | 'reconciled';
    record?: SideEffectRecord;
    clearedKeys?: readonly string[];
  } {
    this.pruneExpired(now);
    const callDispatchSeq = this.dispatchSeqByCallId.get(callId) ?? ++this.seq;
    this.dispatchSeqByCallId.delete(callId);

    // 1. Successful read/status reconciliation clears ONLY pending UNKNOWN_OR_PARTIAL locks
    //    that were recorded BEFORE this reconcile call was dispatched (prevents same-batch parallel wipe).
    if (!outcome.isError && this.isReconcileTool(toolName)) {
      const cleared: string[] = [];
      for (const [key, rec] of this.records.entries()) {
        if (rec.state === 'UNKNOWN_OR_PARTIAL' && callDispatchSeq > rec.createdSeq) {
          this.records.delete(key);
          cleared.push(key);
        }
      }
      if (cleared.length > 0) {
        return { kind: 'reconciled', clearedKeys: cleared };
      }
      return { kind: 'none' };
    }

    // 2. Non-guarded tools are transparent
    if (!this.isGuardedTool(toolName)) return { kind: 'none' };

    // 3. Do NOT overwrite an existing UNKNOWN_OR_PARTIAL lock when our own guard blocked a retry
    const key = computeCallLockKey(toolName, args);
    if (outcome.errorCode === 'SIDE_EFFECT_RETRY_BLOCKED') {
      return { kind: 'none' };
    }

    const state = classifySideEffectOutcome(outcome, this.options.treatUnknownErrorsAsAmbiguous);
    const createdSeq = ++this.seq;
    const record: SideEffectRecord = {
      key,
      toolName,
      state,
      callId,
      updatedAt: now,
      createdSeq,
      ...(outcome.errorCode || outcome.errorMessage
        ? { reason: outcome.errorCode ?? outcome.errorMessage?.slice(0, 120) }
        : {}),
    };

    if (state === 'CONFIRMED_NOT_APPLIED') {
      // Confirmed non-execution leaves no retry lock
      const prev = this.records.get(key);
      if (prev?.state !== 'UNKNOWN_OR_PARTIAL') {
        this.records.delete(key);
      }
      return { kind: 'updated', record };
    }

    this.records.set(key, record);
    return { kind: 'updated', record };
  }

  /** Snapshot current active lock records for diagnostics or testing. */
  snapshot(): readonly SideEffectRecord[] {
    return [...this.records.values()];
  }

  /** Clear all tracked state (used on disposal). */
  clear(): void {
    this.records.clear();
    this.dispatchSeqByCallId.clear();
  }
}

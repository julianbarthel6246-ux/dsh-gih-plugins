/**
 * DSH Native Collaboration Bridge & Bounded Receipt Observer (GIH-DSH v3.1 Section 8.6).
 *
 * GIH never replaces DSH's subagent/messaging/team runtime. Instead:
 *   - `prepareAssignment` prepares minimal editable briefs and detects live DSH capabilities
 *     and unenforceable constraints without spawning anything.
 *   - Bounded hooks observe real `tools/result`, `subagent/start`, and `subagent/end` events
 *     within scope (without requiring prior `cap_discover` and without storing raw prompts/files).
 *   - `bindAssignment` binds ONLY real host receipts observed in this context (rejecting forged
 *     `started: true`, deduplicating replays, keeping ambiguous/uncorroborated identity unbound).
 *   - Strictly separates `planned`, `activation_acknowledged`, `started`, `ended`,
 *     `result_received`, and `accepted`, and routes stale `goal.version` results to history.
 */

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonicalize } from './canonicalize.js';
import { makeId } from './shared.js';
import { composeBriefJudgmentPrinciple } from './work-mode.js';

function computeDeliverableHash({ goalVersion, summary, structuredOutput = null, artifactRef = null, inputRef = null }) {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize({ goalVersion, summary, structuredOutput, artifactRef, inputRef })))
    .digest('hex');
}

function extractFieldPath(obj, fieldPath) {
  if (fieldPath == null || fieldPath === '') return { found: true, value: obj };
  let cur = obj;
  for (const part of String(fieldPath).split('.')) {
    if (cur == null || typeof cur !== 'object') return { found: false, value: undefined };
    if (part === 'length' && (Array.isArray(cur) || typeof cur === 'string')) {
      cur = cur.length;
    } else if (Object.hasOwn(cur, part)) {
      cur = cur[part];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: cur };
}

function extractTextFromContentBlocks(blocks) {
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const b of blocks) {
    if (typeof b === 'string') parts.push(b);
    else if (b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string') {
      parts.push(b.text);
    }
  }
  return parts.join('\n').trim();
}

function extractStructuredJsonFromText(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 32768) return null;
  const tryParseObj = (candidate) => {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
    return null;
  };
  const direct = tryParseObj(trimmed);
  if (direct) return direct;
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    const fenced = tryParseObj(fenceMatch[1].trim());
    if (fenced) return fenced;
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace && lastBrace - firstBrace <= 16384) {
    const sliced = tryParseObj(trimmed.slice(firstBrace, lastBrace + 1));
    if (sliced) return sliced;
  }
  return null;
}

function extractReferencedTokens(text) {
  const tokens = new Set();
  if (typeof text !== 'string' || !text) return tokens;
  const idMatches = text.match(/\b(?:res|plan|asgn|verif|cmp|dis|rev)_[A-Za-z0-9_-]{3,48}\b/g) ?? [];
  for (const m of idMatches) {
    if (tokens.size >= 32) break;
    tokens.add(m);
  }
  const hashMatches = text.match(/\b[a-f0-9]{64}\b/g) ?? [];
  for (const h of hashMatches) {
    if (tokens.size >= 32) break;
    tokens.add(h);
  }
  return tokens;
}

function computePromptDigest(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  return createHash('sha256').update(text.trim()).digest('hex').slice(0, 24);
}

function evaluateCheckComparison(expected, actual, op = 'eq') {
  if (op === 'eq') return isDeepStrictEqual(actual, expected);
  if (op === 'neq') return !isDeepStrictEqual(actual, expected);
  if (typeof actual === 'number' && typeof expected === 'number') {
    if (op === 'gte') return actual >= expected;
    if (op === 'gt') return actual > expected;
    if (op === 'lte') return actual <= expected;
    if (op === 'lt') return actual < expected;
  }
  return null;
}

function computeProjectionValue(observedObj, proj) {
  if (!observedObj || typeof observedObj !== 'object' || !proj || typeof proj !== 'object') {
    return { ok: false, value: undefined, sourcePath: null, op: null };
  }
  const fromPath = proj.from ?? proj.sourcePath ?? proj.sourceField ?? proj.path ?? null;
  const extracted = extractFieldPath(observedObj, fromPath);
  if (!extracted.found) return { ok: false, value: undefined, sourcePath: fromPath, op: proj.op ?? 'field' };
  const val = extracted.value;
  const op = proj.op ?? 'field';
  if (op === 'field' || op === 'get') return { ok: true, value: val, sourcePath: fromPath, op };
  if (op === 'sum_values') {
    const nums = Array.isArray(val) ? val : val && typeof val === 'object' ? Object.values(val) : null;
    if (!nums || nums.length === 0 || !nums.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return { ok: false, value: undefined, sourcePath: fromPath, op };
    }
    return { ok: true, value: nums.reduce((a, b) => a + b, 0), sourcePath: fromPath, op };
  }
  if (op === 'count') {
    if (Array.isArray(val)) return { ok: true, value: val.length, sourcePath: fromPath, op };
    if (val && typeof val === 'object') return { ok: true, value: Object.keys(val).length, sourcePath: fromPath, op };
  }
  return { ok: false, value: undefined, sourcePath: fromPath, op };
}

export function computeMaterialHash(inputMaterial) {
  if (inputMaterial == null) return null;
  if (typeof inputMaterial === 'string') {
    if (inputMaterial.trim().length === 0) {
      return {
        empty: true,
        hashOnly: false,
        materialHash: null,
        rawContent: null,
        version: null,
        materialId: null,
        transform: null,
      };
    }
    return {
      empty: false,
      hashOnly: false,
      materialHash: createHash('sha256').update(inputMaterial, 'utf8').digest('hex'),
      rawContent: inputMaterial,
      version: null,
      materialId: null,
      transform: null,
    };
  }
  if (typeof inputMaterial === 'object') {
    const hasContentProp = Object.hasOwn(inputMaterial, 'content') && inputMaterial.content !== undefined;
    const rawContent = typeof inputMaterial.content === 'string' ? inputMaterial.content : null;
    if (hasContentProp && rawContent !== null && rawContent.trim().length === 0) {
      return {
        empty: true,
        hashOnly: false,
        materialHash: null,
        rawContent: null,
        version: inputMaterial.version != null ? String(inputMaterial.version) : null,
        materialId: typeof inputMaterial.materialId === 'string' && inputMaterial.materialId.trim() ? inputMaterial.materialId.trim() : null,
        transform: null,
      };
    }
    let materialHash = null;
    let hashOnly = false;
    if (rawContent !== null) {
      materialHash = createHash('sha256').update(rawContent, 'utf8').digest('hex');
    } else if (inputMaterial.content != null) {
      materialHash = createHash('sha256').update(JSON.stringify(canonicalize(inputMaterial.content)), 'utf8').digest('hex');
    } else if (typeof inputMaterial.contentHash === 'string' && inputMaterial.contentHash.trim()) {
      materialHash = inputMaterial.contentHash.trim();
      hashOnly = true;
    }
    const transform =
      inputMaterial.transform &&
      typeof inputMaterial.transform === 'object' &&
      typeof inputMaterial.transform.fromHash === 'string' &&
      typeof inputMaterial.transform.basis === 'string' &&
      inputMaterial.transform.basis.trim()
        ? {
            fromHash: inputMaterial.transform.fromHash.trim(),
            basis: inputMaterial.transform.basis.trim(),
            op: typeof inputMaterial.transform.op === 'string' && inputMaterial.transform.op.trim()
              ? inputMaterial.transform.op.trim()
              : null,
          }
        : null;
    if (!materialHash) return null;
    return {
      empty: false,
      hashOnly,
      materialHash,
      rawContent,
      version: inputMaterial.version != null ? String(inputMaterial.version) : null,
      materialId: typeof inputMaterial.materialId === 'string' && inputMaterial.materialId.trim() ? inputMaterial.materialId.trim() : null,
      transform,
    };
  }
  return null;
}

function applyDeterministicMaterialTransform(rawText, op) {
  if (typeof rawText !== 'string' || !op) return null;
  if (op === 'trim_whitespace') {
    return rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .join('\n');
  }
  if (op === 'sort_rows') {
    return rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .sort()
      .join('\n');
  }
  if (op === 'canonical_json') {
    try {
      return JSON.stringify(canonicalize(JSON.parse(rawText)));
    } catch {
      return null;
    }
  }
  return null;
}

function verifyMaterialCoverageInDispatch(dispatchText, rawContent, { boundMaterial = null } = {}) {
  if (typeof dispatchText !== 'string' || typeof rawContent !== 'string' || rawContent.trim().length === 0) {
    return { status: 'mismatch', reason: 'empty_or_missing_material', observedFragmentMatch: false };
  }
  const idx = dispatchText.indexOf(rawContent);
  if (idx === -1) {
    return { status: 'mismatch', reason: 'material_not_in_dispatched_prompt', observedFragmentMatch: false };
  }
  // If an explicit run-bound material block was declared on the assignment before dispatch,
  // compare byte-for-byte against that bound material (preserving leading zeros, line order, duplicates).
  if (boundMaterial && typeof boundMaterial.rawContent === 'string' && boundMaterial.rawContent.length > 0) {
    if (rawContent === boundMaterial.rawContent && dispatchText.includes(boundMaterial.rawContent)) {
      const scope = boundMaterial.scope === 'partial' ? 'partial_authorized' : 'complete';
      return {
        status: scope,
        reason: scope === 'partial_authorized' ? 'verified_authorized_partial_material' : 'verified_bound_material_delivery',
        observedFragmentMatch: true,
        materialScope: boundMaterial.scope ?? 'full',
      };
    }
    return { status: 'partial', reason: 'bound_material_scope_mismatch', observedFragmentMatch: true };
  }
  // Explicit <material>...</material> block boundary in dispatch text (if present)
  const blocks = [...dispatchText.matchAll(/<material(?:\s[^>]*)?>([\s\S]*?)<\/material>/gi)];
  if (blocks.length > 1) {
    return { status: 'partial', reason: 'ambiguous_material_blocks', observedFragmentMatch: true };
  }
  const matTagMatch = blocks[0];
  if (matTagMatch) {
    const inner = matTagMatch[1].replace(/^\r?\n|\r?\n$/g, '');
    if (rawContent === inner) {
      return { status: 'complete', reason: 'verified_delimited_material_block', observedFragmentMatch: true, materialScope: 'full' };
    }
    return { status: 'partial', reason: 'partial_material_fragment_only', observedFragmentMatch: true };
  }
  // A free-form prefix can itself be a data row. Full coverage requires a
  // declared boundary, a prior binding, or the complete payload.
  if (dispatchText !== rawContent) {
    return { status: 'partial', reason: 'unbounded_freeform_fragment_only', observedFragmentMatch: true };
  }
  return { status: 'complete', reason: 'verified_full_material_delivery', observedFragmentMatch: true, materialScope: 'full' };
}

function findProjectionSpec(projections, fieldKey) {
  if (Array.isArray(projections)) {
    return projections.find((p) => p && typeof p === 'object' && p.targetField === fieldKey) ?? null;
  }
  if (projections && typeof projections === 'object' && Object.hasOwn(projections, fieldKey)) {
    return projections[fieldKey];
  }
  return null;
}

function corroborateFieldAgainstObservedRun(
  runRec,
  fieldKey,
  value,
  projections = null,
  boundContractProjections = null,
  { contractTiming = 'none' } = {}
) {
  if (!runRec || !runRec.hasObservedOutput) return { corroborated: false, mode: 'unobserved', anchor: 'none' };
  const obs = runRec.observedStructuredOutput;
  if (!obs || typeof obs !== 'object') {
    return { corroborated: false, mode: 'no_structured_host_output', anchor: 'none' };
  }
  // 1. Direct same-name field check FIRST — a late projection CANNOT override an observed direct field conflict!
  const direct = extractFieldPath(obs, fieldKey);
  if (direct.found) {
    if (isDeepStrictEqual(direct.value, value)) {
      return { corroborated: true, mode: 'host_observed', anchor: 'direct_observed' };
    }
    return {
      corroborated: false,
      mode: 'direct_field_conflict',
      anchor: 'direct_observed',
      observedValue: direct.value,
      reportedValue: value,
    };
  }
  // 2. Check output contract projection if declared on the assignment/task
  const contractSpec = findProjectionSpec(boundContractProjections, fieldKey);
  const lateSpec = findProjectionSpec(projections, fieldKey);
  if (contractSpec) {
    if (lateSpec) {
      const cPath = contractSpec.sourcePath ?? contractSpec.fromPath ?? contractSpec.path ?? '';
      const lPath = lateSpec.sourcePath ?? lateSpec.fromPath ?? lateSpec.path ?? '';
      const cOp = contractSpec.op ?? 'field';
      const lOp = lateSpec.op ?? 'field';
      if (cPath !== lPath || cOp !== lOp) {
        return {
          corroborated: false,
          mode: 'contract_projection_conflict',
          anchor: contractTiming === 'before_run' ? 'pre_bound_contract' : 'post_hoc',
          contractSpec: { sourcePath: cPath, op: cOp },
          lateSpec: { sourcePath: lPath, op: lOp },
        };
      }
    }
    const projRes = computeProjectionValue(obs, contractSpec);
    if (projRes.ok && isDeepStrictEqual(projRes.value, value)) {
      const isPreBound = contractTiming === 'before_run';
      const preBoundValue = contractTiming === 'before_run' ? true : contractTiming === 'after_run' ? false : null;
      return {
        corroborated: true,
        mode: isPreBound ? 'host_observed_projection' : 'post_hoc_projection',
        anchor: isPreBound ? 'pre_bound_contract' : 'post_hoc',
        projection: {
          sourceRunId: runRec.runId,
          sourcePath: projRes.sourcePath,
          op: projRes.op,
          targetField: fieldKey,
          version: contractSpec?.version ?? 1,
          preBound: preBoundValue,
          bindingTiming: contractTiming,
          recomputedValue: projRes.value,
        },
      };
    }
    return { corroborated: false, mode: 'projection_mismatch', anchor: 'none' };
  }
  // 3. Explicit reproducible post-hoc projection when no direct field exists and no contract conflicts
  if (lateSpec) {
    const projRes = computeProjectionValue(obs, lateSpec);
    if (projRes.ok && isDeepStrictEqual(projRes.value, value)) {
      return {
        corroborated: true,
        mode: 'post_hoc_projection',
        anchor: 'post_hoc',
        projection: {
          sourceRunId: runRec.runId,
          sourcePath: projRes.sourcePath,
          op: projRes.op,
          targetField: fieldKey,
          version: lateSpec?.version ?? 1,
          preBound: false,
          bindingTiming: 'post_hoc',
          recomputedValue: projRes.value,
        },
      };
    }
    return { corroborated: false, mode: 'projection_mismatch', anchor: 'none' };
  }
  // 4. No arbitrary same-value leaf/sum search — heterogeneous outputs must bind explicit projections
  return { corroborated: false, mode: 'value_not_in_observed_output', anchor: 'none' };
}

function formatVerifiedSummary(structuredOutput, coveredFields = []) {
  if (!structuredOutput || typeof structuredOutput !== 'object') return '';
  const keys = coveredFields.length > 0 ? coveredFields : Object.keys(structuredOutput);
  const parts = [];
  for (const k of keys) {
    const res = extractFieldPath(structuredOutput, k);
    if (res.found) {
      parts.push(`${k}=${typeof res.value === 'object' ? JSON.stringify(res.value) : String(res.value)}`);
    }
  }
  return parts.join(', ');
}

export const DSH_COLLAB_TOOLS = Object.freeze([
  'subagent',
  'subagent_fork',
  'list_agents',
  'send_message',
  'wait_agent',
  'interrupt_agent',
  'team_task_create',
  'team_task_list',
  'team_task_get',
  'team_task_update',
]);

const EVIDENCE_SOURCES = Object.freeze(['self_report', 'self_check', 'independent_verification']);
const MAX_OBSERVED_RECEIPTS = 256;
const MAX_OBSERVED_RUNS = 256;

const fail = (code, error, extra = {}) => ({ ok: false, code, ...extra, error });
const failExec = (code, error, extra = {}) => ({ ok: false, code, ...extra, executed: false, agentsStarted: 0, error });

/**
 * Probe currently declared/available DSH collaboration capabilities.
 * Never enables Team or mutates host permissions.
 */
const ALLOWED_REVIEW_OUTPUT_KEYS = Object.freeze([
  'reviewId',
  'stance',
  'summary',
  'reasoning',
  'checkedScope',
  'evidenceRefs',
  'dissentRef',
  'replyTo',
  'suggestedAction',
  'targetResultId',
  'total',
  'mode',
]);

/**
 * Bounded, allowlisted extraction of optional structured review fields from
 * subagent/end.lastAssistantMessage. Never copies raw multimodal blocks or
 * arbitrary full transcripts into logs/caches (Section 4.2.4).
 */
export function extractBoundedReviewPayload(lastAssistantMessage, maxBytes = 8192) {
  if (!lastAssistantMessage) return null;
  const blocks = Array.isArray(lastAssistantMessage)
    ? lastAssistantMessage
    : Array.isArray(lastAssistantMessage?.content)
      ? lastAssistantMessage.content
      : typeof lastAssistantMessage === 'string'
        ? [{ type: 'text', text: lastAssistantMessage }]
        : [];

  const text = blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!text) return null;

  let parsed = null;
  const parseWholeObject = (raw) => {
    const t = raw.trim();
    if (!t.startsWith('{') || !t.endsWith('}')) return null;
    try {
      const obj = JSON.parse(t);
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
    } catch {
      return null;
    }
  };
  parsed = parseWholeObject(text);
  if (!parsed) {
    const fenceOnly = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
    if (fenceOnly) {
      parsed = parseWholeObject(fenceOnly[1]);
    }
  }
  if (!parsed) return null;

  const out = {};
  for (const key of ALLOWED_REVIEW_OUTPUT_KEYS) {
    if (Object.hasOwn(parsed, key) && parsed[key] !== undefined) {
      out[key] = parsed[key];
    }
  }
  if (Object.keys(out).length === 0) return null;
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > maxBytes) {
    const truncatedSummary =
      typeof out.summary === 'string' && out.summary.trim()
        ? out.summary.slice(0, 256)
        : '[truncated]';
    return {
      ...(typeof out.reviewId === 'string' ? { reviewId: out.reviewId } : {}),
      ...(typeof out.stance === 'string' ? { stance: out.stance } : {}),
      summary: truncatedSummary,
      truncated: true,
    };
  }
  return out;
}

export function probeHostCollaborationCapabilities(
  declaredToolNames = [],
  { teamEnabled = false, delegationAllowed = true, sessionQueryAvailable = null, requestAllowed = null } = {}
) {
  const names = declaredToolNames instanceof Set ? declaredToolNames : new Set(declaredToolNames ?? []);
  const subagentTools = ['subagent', 'subagent_fork'].filter((t) => names.has(t));
  const controlTools = ['list_agents', 'send_message', 'wait_agent', 'interrupt_agent'].filter((t) => names.has(t));
  const teamTools = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'].filter((t) => names.has(t));

  const toolVisible = {
    subagent: names.has('subagent'),
    subagent_fork: names.has('subagent_fork'),
    send_message: names.has('send_message'),
    list_agents: names.has('list_agents'),
    wait_agent: names.has('wait_agent'),
    interrupt_agent: names.has('interrupt_agent'),
    team_tasks: teamTools.length > 0,
  };

  const effectiveDelegationAllowed = Boolean(delegationAllowed) && requestAllowed !== false;
  const canSpawnSubagent = Boolean(effectiveDelegationAllowed && subagentTools.length > 0);
  const canForkSubagent = Boolean(effectiveDelegationAllowed && names.has('subagent_fork'));
  const canMessage = controlTools.includes('send_message');
  const canListAgents = controlTools.includes('list_agents');
  const canWaitAgent = controlTools.includes('wait_agent');
  const canInterrupt = controlTools.includes('interrupt_agent');
  const canUseTeamTasks = Boolean(teamEnabled && teamTools.length > 0);

  const degradations = [];
  if (!effectiveDelegationAllowed) degradations.push('delegation_forbidden_by_policy');
  if (subagentTools.length === 0) degradations.push('no_subagent_tool');
  if (!canMessage) degradations.push('no_multi_turn_messaging');
  if (canMessage && sessionQueryAvailable === false) {
    degradations.push('idle_session_continuation_may_fail_without_session_query');
  }
  if (!canUseTeamTasks) degradations.push('team_tasks_unavailable');

  return {
    canSpawnSubagent,
    canForkSubagent,
    canMessage,
    canListAgents,
    canWaitAgent,
    canInterrupt,
    canUseTeamTasks,
    toolVisible,
    requestAllowed: effectiveDelegationAllowed,
    sessionQueryAvailable,
    availableTools: [...subagentTools, ...controlTools, ...(teamEnabled ? teamTools : [])],
    degradations,
  };
}

export class DshCollaborationBridge {
  constructor({ parentSessionId = null } = {}) {
    this.parentSessionId = parentSessionId;
    this.assignments = new Map(); // assignmentId -> assignment record
    this.receipts = new Map(); // receiptRef -> observed tool receipt metadata
    this.runs = new Map(); // runId -> observed subagent lifecycle record
    this.childSessionToRuns = new Map(); // childSessionId -> Set<runId>
    this.nameToSessionIds = new Map(); // agentName -> Set<childSessionId>
    this.interruptRequests = new Map(); // targetName -> { requestedAt, accepted, confirmedStopped }
    this.verifications = new Map(); // verificationId -> bound attestation or comparison record
    this.messageDeliveries = []; // bounded host-observed send_message deliveries
    this.peerMessages = new Map(); // dedupKey -> observed host peer message delivery fact
    this.activeRunBySession = new Map(); // childSessionId -> currently active runId
    this._dispatchTexts = new Map(); // private ephemeral receiptRef -> raw dispatch text (never serialized/exposed, bounded by MAX_OBSERVED_RECEIPTS)
    this._runDeclaredReviewId = new Map(); // runId -> declared reviewId
    this._registeredMaterials = new Map(); // materialHash -> verified raw text (bounded, cleared on close/dispose)
    this._reviewSession = null;
    this._reviewHostToken = null;
    this._verifSeq = 0;
    this._eventSeq = 0;
  }

  _nextEventSeq() {
    this._eventSeq += 1;
    return this._eventSeq;
  }

  _getContractTimingForRun(asgn, runRec) {
    if (!asgn?.outputContract) return 'none';
    return this._bindingTiming(asgn, runRec, asgn.contractBoundSeq);
  }

  _bindingTiming(asgn, runRec, boundSeq) {
    if (boundSeq == null) return 'unknown';
    const events = [
      runRec?.startedSeq,
      ...(asgn.boundReceiptRefs ?? []).map((ref) => this.receipts.get(ref)?.observedSeq),
    ].filter(Number.isSafeInteger);
    if (!events.length) return 'unknown';
    return boundSeq < Math.min(...events) ? 'before_run' : 'after_run';
  }

  attachReviewSession(reviewSession) {
    this._reviewSession = reviewSession ?? null;
    this._reviewHostToken = reviewSession?.getHostWriteToken?.() ?? null;
  }

  observePeerMessageEvent({
    parentSessionId = null,
    recipientSessionId = null,
    senderSessionId = null,
    senderRunId = null,
    sourceKind = null,
    sourceForm = null,
    messageId = null,
    seq = null,
    sendSucceeded = null,
    recipientObserved = null,
    recipientReplied = null,
    recipientFollowUpRunId = null,
    replyRunId = null,
    followUpAssistantText = null,
    followUpDeclaredReviewId = null,
    followUpReplyTo = null,
    followUpHasOutput = null,
    reviewId = null,
    targetRef = null,
    ts = null,
  } = {}) {
    if (parentSessionId && this.parentSessionId && parentSessionId !== this.parentSessionId) {
      return { recorded: false, ignoredReason: 'cross_parent_session_isolated' };
    }
    if (sourceKind === 'subagent-settled') {
      return { recorded: false, ignoredReason: 'host_settlement_notice_not_peer_opinion' };
    }
    if (sourceKind !== 'agent-message') {
      return { recorded: false, ignoredReason: 'non_agent_message_source' };
    }
    const effectiveParent = parentSessionId ?? this.parentSessionId;
    if (effectiveParent && senderSessionId && senderSessionId === effectiveParent) {
      return { recorded: false, ignoredReason: 'startup_delegation_not_peer_feedback' };
    }
    if (senderSessionId && recipientSessionId && senderSessionId === recipientSessionId) {
      return { recorded: false, ignoredReason: 'self_message' };
    }
    const dedupKey = messageId
      ? 'mid:' + messageId
      : senderSessionId && recipientSessionId && seq != null
        ? 'ev:' + senderSessionId + '->' + recipientSessionId + ':' + seq
        : null;
    if (!dedupKey) {
      return { recorded: false, ignoredReason: 'missing_verifiable_message_correlation_key' };
    }
    const resolvedSenderRunId =
      senderRunId ?? (senderSessionId ? this.activeRunBySession.get(senderSessionId) ?? null : null);
    let parsedFollowUpReviewId =
      typeof followUpDeclaredReviewId === 'string' && followUpDeclaredReviewId.trim()
        ? followUpDeclaredReviewId.trim()
        : null;
    let parsedFollowUpReplyTo =
      typeof followUpReplyTo === 'string' && followUpReplyTo.trim()
        ? followUpReplyTo.trim()
        : null;
    let inferredFollowUpHasOutput = followUpHasOutput === true || recipientReplied === true;
    if (typeof followUpAssistantText === 'string' && followUpAssistantText.trim()) {
      inferredFollowUpHasOutput = true;
      const b = extractBoundedReviewPayload(followUpAssistantText);
      if (b) {
        if (!parsedFollowUpReviewId && typeof b.reviewId === 'string' && b.reviewId.trim()) {
          parsedFollowUpReviewId = b.reviewId.trim();
        }
        if (!parsedFollowUpReplyTo && typeof b.replyTo === 'string' && b.replyTo.trim()) {
          parsedFollowUpReplyTo = b.replyTo.trim();
        }
      }
    }
    const existing = this.peerMessages.get(dedupKey);
    if (existing) {
      if (parentSessionId && !existing.parentSessionId) existing.parentSessionId = parentSessionId;
      if (senderSessionId && !existing.senderSessionId) existing.senderSessionId = senderSessionId;
      if (recipientSessionId && !existing.recipientSessionId) existing.recipientSessionId = recipientSessionId;
      if (resolvedSenderRunId && !existing.senderRunId) existing.senderRunId = resolvedSenderRunId;
      if (seq != null && existing.observedSeq == null) existing.observedSeq = seq;
      if (sendSucceeded === true) existing.sendSucceeded = true;
      if (recipientObserved === true) {
        existing.recipientObserved = true;
        if (ts && !existing.recipientObservedAt) existing.recipientObservedAt = ts;
      }
      if (recipientFollowUpRunId && !existing.recipientFollowUpRunId) existing.recipientFollowUpRunId = recipientFollowUpRunId;
      if (inferredFollowUpHasOutput) existing.followUpHasOutput = true;
      if (parsedFollowUpReviewId) existing.followUpDeclaredReviewId = parsedFollowUpReviewId;
      if (parsedFollowUpReplyTo) existing.followUpReplyTo = parsedFollowUpReplyTo;
      if (replyRunId && !existing.recipientFollowUpRunId) existing.recipientFollowUpRunId = replyRunId;
      if (reviewId && !existing.reviewId) existing.reviewId = reviewId;
      if (targetRef && !existing.targetRef) existing.targetRef = targetRef;
      this._reconcilePeerMessageReply(existing);
      return { recorded: true, deduplicated: true, record: structuredClone(existing) };
    }
    const nowIso = ts ?? new Date().toISOString();
    const record = {
      dedupKey,
      parentSessionId: effectiveParent ?? null,
      messageId: messageId ?? null,
      senderSessionId: senderSessionId ?? null,
      senderRunId: resolvedSenderRunId,
      recipientSessionId: recipientSessionId ?? null,
      sourceKind: sourceKind ?? 'agent-message',
      sourceForm: sourceForm ?? 'relay',
      observedSeq: seq ?? null,
      sendSucceeded: sendSucceeded === true,
      recipientObserved: recipientObserved === true,
      recipientObservedAt: recipientObserved === true ? nowIso : null,
      recipientFollowUpRunId: recipientFollowUpRunId ?? (recipientReplied === true ? replyRunId ?? null : null),
      followUpHasOutput: inferredFollowUpHasOutput,
      followUpDeclaredReviewId: parsedFollowUpReviewId,
      followUpReplyTo: parsedFollowUpReplyTo,
      recipientReplyStatus: 'no_reply',
      recipientReplied: false,
      replyRunId: null,
      reviewId: reviewId ?? null,
      targetRef: targetRef ?? null,
      observedAt: nowIso,
    };
    this._reconcilePeerMessageReply(record);
    this.peerMessages.set(dedupKey, record);
    if (this.peerMessages.size > 128) {
      const oldest = this.peerMessages.keys().next().value;
      if (oldest !== undefined) this.peerMessages.delete(oldest);
    }
    return { recorded: true, deduplicated: false, record: structuredClone(record) };
  }

  _reconcilePeerMessageReply(pm) {
    if (!pm) return;
    if (!pm.recipientObserved || !pm.followUpHasOutput) {
      pm.recipientReplyStatus = 'no_reply';
      pm.recipientReplied = false;
      pm.replyRunId = null;
      return;
    }
    const effectiveMsgReviewId =
      pm.reviewId ?? (pm.senderRunId ? this._runDeclaredReviewId.get(pm.senderRunId) ?? null : null);
    if (effectiveMsgReviewId && pm.followUpDeclaredReviewId && effectiveMsgReviewId !== pm.followUpDeclaredReviewId) {
      pm.recipientReplyStatus = 'unrelated_review';
      pm.recipientReplied = false;
      pm.replyRunId = null;
      return;
    }
    if (pm.followUpReplyTo && pm.messageId && pm.followUpReplyTo !== pm.messageId) {
      pm.recipientReplyStatus = 'replied_to_other_message';
      pm.recipientReplied = false;
      pm.replyRunId = null;
      return;
    }
    pm.recipientReplyStatus = 'replied';
    pm.recipientReplied = true;
    pm.replyRunId = pm.recipientFollowUpRunId ?? pm.replyRunId ?? null;
  }

  getPeerDeliveryProof({
    parentSessionId = null,
    senderSessionId = null,
    recipientSessionId = null,
    messageId = null,
    messageIds = null,
    senderRunId = null,
    reviewId = null,
  } = {}) {
    const idSet = Array.isArray(messageIds) ? new Set(messageIds.filter(Boolean)) : null;
    const matches = [];
    for (const rec of this.peerMessages.values()) {
      if (parentSessionId && rec.parentSessionId && rec.parentSessionId !== parentSessionId) continue;
      if (messageId && rec.messageId !== messageId) continue;
      if (idSet) {
        if (!rec.messageId || !idSet.has(rec.messageId)) continue;
      }
      if (senderSessionId && rec.senderSessionId !== senderSessionId) continue;
      if (recipientSessionId && rec.recipientSessionId !== recipientSessionId) continue;
      if (senderRunId && rec.senderRunId !== senderRunId) continue;
      if (reviewId && rec.reviewId && rec.reviewId !== reviewId) continue;
      if (reviewId && !rec.reviewId && !idSet && !senderRunId) continue;
      matches.push(rec);
    }
    // Never stitch partial flags across different messages into one synthetic delivery proof.
    const best =
      matches.find((m) => m.sendSucceeded && m.recipientObserved && m.recipientReplied) ??
      matches.find((m) => m.recipientObserved && m.recipientReplied) ??
      matches.find((m) => m.sendSucceeded && m.recipientObserved) ??
      matches.find((m) => m.recipientObserved) ??
      matches.find((m) => m.sendSucceeded) ??
      matches[0] ??
      null;
    return {
      matchedCount: matches.length,
      sendSucceeded: Boolean(best?.sendSucceeded),
      recipientObserved: Boolean(best?.recipientObserved),
      recipientFollowUpRunId: best?.recipientFollowUpRunId ?? null,
      recipientReplyStatus: best?.recipientReplyStatus ?? 'no_reply',
      recipientReplied: Boolean(best?.recipientReplied),
      replyRunId: best?.replyRunId ?? null,
      messageIds: matches.map((m) => m.messageId).filter(Boolean),
      records: matches.map((m) => structuredClone(m)),
    };
  }

  inspectTargetDeliveryToSession({
    sessionId,
    reviewId = null,
    targetKey = null,
    targetKind = null,
    targetResultId = null,
    targetContentHash = null,
    targetPlanObjective = null,
    targetPlanAcceptance = null,
    targetPlanConstraints = null,
    reviewScope = null,
    targetDeliverableSummary = null,
    targetStructuredOutput = null,
    targetExperienceText = null,
  } = {}) {
    if (!sessionId) {
      return {
        invited: false,
        targetVersionDelivered: false,
        deliveredFields: [],
        deliveredScopes: [],
        reason: 'missing_session',
      };
    }
    let invited = false;
    let targetVersionDelivered = false;
    let reason = 'not_delivered';
    const deliveredFields = new Set();
    const deliveredScopes = new Set();

    const scopeList = Array.isArray(reviewScope) ? reviewScope.filter((s) => typeof s === 'string' && s.trim()) : [];
    const accList = Array.isArray(targetPlanAcceptance) ? targetPlanAcceptance.filter((s) => typeof s === 'string' && s.trim()) : [];
    const conList = Array.isArray(targetPlanConstraints) ? targetPlanConstraints.filter((s) => typeof s === 'string' && s.trim()) : [];

    const inspectTextDelivery = (text) => {
      if (typeof text !== 'string' || !text.trim()) return false;
      if (targetContentHash && text.includes(targetContentHash)) {
        deliveredFields.add('contentHash');
      }
      if (targetKind === 'plan') {
        let sawObjective = false;
        let sawCriteria = false;
        if (targetPlanObjective && text.includes(targetPlanObjective)) {
          sawObjective = true;
          deliveredFields.add('objective');
          deliveredScopes.add('objective');
        }
        for (const a of accList) {
          if (text.includes(a)) {
            sawCriteria = true;
            deliveredFields.add('acceptance');
            deliveredScopes.add(a);
          }
        }
        for (const c of conList) {
          if (text.includes(c)) {
            sawCriteria = true;
            deliveredFields.add('constraints');
            deliveredScopes.add(c);
          }
        }
        if (scopeList.length > 0) {
          return scopeList.some((sc) => deliveredScopes.has(sc));
        }
        if (accList.length > 0 || conList.length > 0) {
          return sawCriteria;
        }
        return sawObjective;
      }
      if (targetKind === 'deliverable') {
        let matched = false;
        if (targetDeliverableSummary && targetDeliverableSummary.length >= 4 && text.includes(targetDeliverableSummary)) {
          deliveredFields.add('summary');
          deliveredScopes.add('summary');
          matched = scopeList.length === 0 || scopeList.includes('summary');
        }
        if (targetStructuredOutput && typeof targetStructuredOutput === 'object') {
          const serialized = JSON.stringify(targetStructuredOutput);
          if (serialized.length >= 4 && text.includes(serialized)) {
            deliveredFields.add('structuredOutput');
            deliveredScopes.add('structuredOutput');
            for (const key of scopeList) {
              if (extractFieldPath(targetStructuredOutput, key).found) deliveredScopes.add(key);
            }
            matched = matched || scopeList.length === 0 || scopeList.some((key) => deliveredScopes.has(key));
          }
        }
        return matched;
      }
      if (targetKind === 'experience') {
        if (targetExperienceText && targetExperienceText.length >= 4 && text.includes(targetExperienceText)) {
          deliveredFields.add('experienceText');
          for (const s of scopeList) deliveredScopes.add(s);
          return true;
        }
        return false;
      }
      return false;
    };

    for (const pm of this.peerMessages.values()) {
      if (pm.recipientSessionId !== sessionId || !pm.recipientObserved) continue;
      if ((reviewId && pm.reviewId === reviewId) || (targetKey && pm.targetRef === targetKey) || (targetResultId && pm.targetRef === targetResultId)) {
        invited = true;
        if (pm.messageId) {
          for (const rcpt of this.receipts.values()) {
            if (rcpt.messageId === pm.messageId) {
              const txt = this._dispatchTexts.get(rcpt.receiptRef);
              if (inspectTextDelivery(txt)) {
                targetVersionDelivered = true;
                reason = 'peer_message_delivered_target_version';
              }
            }
          }
        }
      }
    }

    for (const receipt of this.receipts.values()) {
      if (receipt.isError) continue;
      const matchesSession =
        receipt.resolvedChildSessionId === sessionId ||
        (receipt.agentName && this.nameToSessionIds.get(receipt.agentName)?.has(sessionId));
      if (!matchesSession) continue;
      const refs = receipt.referencedIds ?? [];
      if ((reviewId && refs.includes(reviewId)) || (targetResultId && refs.includes(targetResultId))) {
        invited = true;
      }
      const txt = this._dispatchTexts.get(receipt.receiptRef);
      if (inspectTextDelivery(txt)) {
        invited = true;
        targetVersionDelivered = true;
        reason = 'dispatch_delivered_target_version';
      }
    }

    if (invited && !targetVersionDelivered) {
      reason = deliveredFields.has('objective')
        ? 'objective_only_without_target_criteria'
        : 'id_only_without_target_version_content';
    }
    return {
      invited,
      targetVersionDelivered,
      deliveredFields: [...deliveredFields],
      deliveredScopes: [...deliveredScopes],
      reason,
    };
  }

  hasTargetDeliveryToSession(opts = {}) {
    return this.inspectTargetDeliveryToSession(opts).targetVersionDelivered;
  }

  /**
   * Prepare an editable task assignment brief for the model to execute via DSH native tools.
   * Does NOT spawn any subagent or approve execution.
   */
  prepareAssignment({
    plan,
    taskId,
    hostCapabilities,
    requestedIsolation = null,
    readOnlyRequired = false,
    includeJudgmentPrinciple = true,
    channelAlreadyHasPrinciple = false,
    promptsDisabled = false,
    outputContract = null,
    projections = null,
    inputMaterial = null,
  } = {}) {
    if (!plan || plan.schemaVersion !== 2) {
      return failExec('INVALID_PLAN', 'Expected a valid v2 plan.');
    }
    const task = (plan.tasks ?? []).find((t) => t.id === taskId);
    if (!task) {
      return failExec('TASK_NOT_FOUND', `Task '${taskId}' not found in plan '${plan.planId}'.`, {
        planId: plan.planId,
        revision: plan.revision,
      });
    }
    const role = (plan.roles ?? []).find((r) => r.id === task.owner);
    const caps = hostCapabilities ?? probeHostCollaborationCapabilities([]);

    const unenforceableConstraints = [];
    const advisoryHints = [];
    if (readOnlyRequired) {
      unenforceableConstraints.push({
        constraint: 'read_only_enforcement',
        reason: '显式要求只读，但自然语言角色说明无法强制文件只读或隔离，必须依赖宿主权限与审批边界。',
      });
    } else if ((plan.goal?.constraints ?? []).some((c) => /只读|不(?:要|可|得|能)?修改|禁止修改|read-?only|do not modify/i.test(String(c)))) {
      advisoryHints.push({
        hint: 'read_only_prose_detected',
        advisoryOnly: true,
        reason: '目标约束文本包含只读措辞；若需硬性只读保障请显式传 readOnlyRequired=true 并核对宿主权限。',
      });
    }
    const wantsBlind =
      requestedIsolation === 'blind' || plan.independence?.requested === 'initial_drafts';
    if (wantsBlind) {
      if (caps.canForkSubagent && !caps.availableTools.includes('subagent')) {
        unenforceableConstraints.push({
          constraint: 'blind_context_isolation',
          reason: 'subagent_fork 会继承父会话历史，无法声称盲审独立；请改标普通交叉复核。',
        });
      } else {
        unenforceableConstraints.push({
          constraint: 'blind_context_isolation',
          reason: '需确认子会话未共享相同初稿上下文；未核实前独立性保持 unknown。',
        });
      }
    }

    const candidateNativeTools = [];
    if (role?.binding === 'self') {
      candidateNativeTools.push('self_direct');
    } else if (caps.canSpawnSubagent) {
      if (caps.availableTools.includes('subagent')) candidateNativeTools.push('subagent');
      if (caps.availableTools.includes('subagent_fork')) candidateNativeTools.push('subagent_fork');
      if (caps.canMessage) candidateNativeTools.push('send_message');
      if (caps.canWaitAgent) candidateNativeTools.push('wait_agent');
      if (caps.canUseTeamTasks) candidateNativeTools.push('team_task_create', 'team_task_update');
    } else {
      unenforceableConstraints.push({
        constraint: 'no_host_delegation',
        reason: '当前宿主未提供子代理委托工具或策略禁止委托；可降级由当前代理自查，真实新增代理数保持 0。',
      });
    }

    const effectiveContract = outputContract ?? projections ?? task.outputContract ?? null;
    const boundMatInfo = inputMaterial != null ? computeMaterialHash(inputMaterial) : null;
    const boundMaterial =
      boundMatInfo && !boundMatInfo.empty && !boundMatInfo.hashOnly && typeof boundMatInfo.rawContent === 'string'
        ? {
            materialId: boundMatInfo.materialId ?? makeId('mat'),
            materialHash: boundMatInfo.materialHash,
            version: boundMatInfo.version ?? 1,
            scope: typeof inputMaterial === 'object' && inputMaterial?.scope === 'partial' ? 'partial' : 'full',
            rawContent: boundMatInfo.rawContent,
          }
        : null;
    const createdSeq = this._nextEventSeq();
    const assignmentId = makeId('asgn');
    const assignment = {
      assignmentId,
      planId: plan.planId,
      planRevision: plan.revision,
      goalVersion: plan.goal.version,
      taskId: task.id,
      taskRevision: task.taskRevision ?? 1,
      roleId: task.owner,
      duty: role?.duty ?? '',
      expectedOutput: task.output,
      outputContract: effectiveContract,
      contractBoundSeq: effectiveContract ? createdSeq : null,
      boundMaterial,
      createdSeq,
      dependsOn: [...(task.dependsOn ?? [])],
      lifecycleState: 'planned',
      candidateNativeTools,
      unenforceableConstraints,
      boundReceiptRefs: [],
      childSessionId: null,
      agentName: null,
      runIds: [],
      deliverables: [],
      staleResults: [],
      acceptance: null,
      acceptanceHistory: [],
      createdAt: new Date().toISOString(),
    };
    this.assignments.set(assignmentId, assignment);

    const judgmentPrinciple = composeBriefJudgmentPrinciple({
      includeJudgmentPrinciple,
      alreadyInjectedInChannel: channelAlreadyHasPrinciple,
      promptsDisabled,
    });

    return {
      ok: true,
      assignmentId,
      planId: plan.planId,
      revision: plan.revision,
      goalVersion: plan.goal.version,
      taskId: task.id,
      roleId: task.owner,
      state: 'planned',
      executed: false,
      agentsStarted: 0,
      advisoryHints,
      brief: {
        objective: plan.goal.objective,
        constraints: plan.goal.constraints,
        acceptance: plan.goal.acceptance,
        duty: assignment.duty,
        ...(judgmentPrinciple ? { judgmentPrinciple } : {}),
        expectedOutput: assignment.expectedOutput,
        dependsOn: assignment.dependsOn,
      },
      candidateNativeTools,
      unenforceableConstraints,
      note: '仅生成可编辑的任务摘要与候选原生工具，未启动任何宿主代理，也不会替用户批准执行。',
    };
  }

  /**
   * Bounded observation of a DSH native tool result.
   * Does NOT store raw prompt/message bodies or user files.
   * Works without requiring prior `cap_discover`.
   */
  observeToolResult({ toolName, callId = null, args = null, result = null, isError = false, parentSessionId = null, ts = null } = {}) {
    if (!DSH_COLLAB_TOOLS.includes(toolName)) return null;
    if (parentSessionId && !this.parentSessionId) this.parentSessionId = parentSessionId;

    const receiptRef = callId ? `rcpt_${toolName}_${callId}` : makeId(`rcpt_${toolName}`);
    if (callId && this.receipts.has(receiptRef)) {
      return this.receipts.get(receiptRef);
    }
    const nowIso = ts ?? new Date().toISOString();

    const parsed = result && typeof result === 'object' ? result : {};
    const kind = parsed.kind ?? (toolName === 'send_message' ? 'message_delivery' : toolName === 'interrupt_agent' ? 'interrupt_request' : 'tool_result');
    const agentName =
      typeof parsed.name === 'string'
        ? parsed.name
        : typeof args?.agent === 'string'
          ? args.agent
          : null;
    const messageId = typeof parsed.messageId === 'string' ? parsed.messageId : null;
    const accepted = typeof parsed.accepted === 'boolean' ? parsed.accepted : null;

    const rawDispatchText =
      typeof args?.prompt === 'string'
        ? args.prompt
        : typeof args?.message === 'string'
          ? args.message
          : '';
    const promptDigest = computePromptDigest(rawDispatchText);
    const referencedIds = [...extractReferencedTokens(rawDispatchText)];

    const receipt = {
      receiptRef,
      toolName,
      callId,
      kind,
      agentName,
      messageId,
      accepted,
      isError: Boolean(isError),
      parentSessionId: parentSessionId ?? this.parentSessionId,
      promptDigest,
      referencedIds,
      observedSeq: this._nextEventSeq(),
      ts: nowIso,
      boundAssignmentId: null,
      resolvedChildSessionId: null,
      correlatedRunIds: [],
    };

    if (toolName === 'send_message' && !isError) {
      this.messageDeliveries.push({
        receiptRef,
        messageId,
        fromSessionId: parentSessionId ?? this.parentSessionId,
        targetAgentName: agentName,
        accepted,
        promptDigest,
        referencedIds,
        ts: nowIso,
      });
      if (this.messageDeliveries.length > MAX_OBSERVED_RECEIPTS) {
        this.messageDeliveries.shift();
      }
    }

    if (toolName === 'interrupt_agent' && agentName && !isError && accepted === true) {
      this.interruptRequests.set(agentName, {
        agentName,
        requestedAt: nowIso,
        accepted: true,
        confirmedStopped: false,
      });
    }

    this.receipts.set(receiptRef, receipt);
    if (rawDispatchText) {
      this._dispatchTexts.set(receiptRef, rawDispatchText);
    }
    this._evictReceiptIfOverLimit();

    if (typeof parsed.id === 'string' && parsed.id.trim() && agentName) {
      this.registerNameResolution(agentName, parsed.id.trim());
    } else {
      this._reconcileReceiptWithRuns(receipt);
    }
    return receipt;
  }

  /**
   * Observe real DSH `subagent/start` event (`SubagentRunInfo`).
   */
  observeSubagentStart(info = {}) {
    if (!info?.runId) return null;
    const existing = this.runs.get(info.runId);
    const nowIso = new Date().toISOString();
    const record = existing ?? {
      runId: info.runId,
      provider: info.provider ?? 'unknown',
      parentSessionId: info.parentSessionId ?? this.parentSessionId,
      childSessionId: info.id ?? null,
      local: info.local ?? null,
      agentName: info.name ?? null,
      startedSeq: this._nextEventSeq(),
      endedSeq: null,
      startedAt: nowIso,
      endedAt: null,
      stopReason: null,
      state: 'started',
      duplicateStartCount: 0,
      hasObservedOutput: false,
      observedOutputHash: null,
      observedStructuredOutput: null,
      observedReferencedIds: [],
    };
    if (existing) {
      if (record.startedAt !== null) {
        record.duplicateStartCount += 1;
      } else {
        record.startedAt = nowIso;
        if (record.startedSeq == null) record.startedSeq = this._nextEventSeq();
      }
      if (info.id && !record.childSessionId) record.childSessionId = info.id;
      if (info.name && !record.agentName) record.agentName = info.name;
    } else {
      this.runs.set(info.runId, record);
      this._evictRunIfOverLimit();
    }
    if (record.childSessionId) {
      this.activeRunBySession.set(record.childSessionId, record.runId);
    }
    this._linkRunSession(record);
    this._syncAssignmentsFromRun(record);


    return record;
  }

  /**
   * Observe real DSH `subagent/end` event (`SubagentRunEndInfo`).
   */
  observeSubagentEnd(info = {}) {
    if (!info?.runId) return null;
    let record = this.runs.get(info.runId);
    const nowIso = info.endedAt ?? new Date().toISOString();
    const observedText = extractTextFromContentBlocks(info.lastAssistantMessage ?? info.observedOutput ?? null);
    const hasObservedOutput = observedText.length > 0;
    const observedOutputHash = hasObservedOutput ? createHash('sha256').update(observedText).digest('hex') : null;
    const observedStructuredOutput = hasObservedOutput ? extractStructuredJsonFromText(observedText) : null;
    const observedReferencedIds = hasObservedOutput ? [...extractReferencedTokens(observedText)] : [];

    if (!record) {
      record = {
        runId: info.runId,
        provider: info.provider ?? 'unknown',
        parentSessionId: info.parentSessionId ?? this.parentSessionId,
        childSessionId: info.id ?? null,
        local: info.local ?? null,
        agentName: info.name ?? null,
        startedSeq: null,
        endedSeq: this._nextEventSeq(),
        startedAt: null,
        endedAt: nowIso,
        stopReason: info.stopReason ?? 'ended',
        state: 'ended',
        duplicateStartCount: 0,
        hasObservedOutput,
        observedOutputHash,
        observedStructuredOutput,
        observedReferencedIds,
      };
      this.runs.set(info.runId, record);
      this._evictRunIfOverLimit();
    } else {
      record.endedSeq = record.endedSeq ?? this._nextEventSeq();
      record.endedAt = record.endedAt ?? nowIso;
      record.stopReason = info.stopReason ?? record.stopReason ?? 'ended';
      record.state = 'ended';
      if (info.id && !record.childSessionId) record.childSessionId = info.id;
      if (info.name && !record.agentName) record.agentName = info.name;
      if (hasObservedOutput) {
        record.hasObservedOutput = true;
        record.observedOutputHash = observedOutputHash;
        record.observedStructuredOutput = observedStructuredOutput;
        record.observedReferencedIds = observedReferencedIds;
      }
    }

    this._linkRunSession(record);

    if (record.agentName && this.interruptRequests.has(record.agentName)) {
      const stillActive = [...this.runs.values()].some(
        (r) => r.agentName === record.agentName && r.state !== 'ended'
      );
      if (!stillActive) {
        this.interruptRequests.get(record.agentName).confirmedStopped = true;
      }
    }

    this._syncAssignmentsFromRun(record);

    if (record.childSessionId && this.activeRunBySession.get(record.childSessionId) === record.runId) {
      this.activeRunBySession.delete(record.childSessionId);
    }

    const runCompletedCleanly = record.state === 'ended' && !this._isRunInterrupted(record);
    const bounded = info.lastAssistantMessage ? extractBoundedReviewPayload(info.lastAssistantMessage) : null;
    const declaredReviewId =
      typeof bounded?.reviewId === 'string' && bounded.reviewId.trim() ? bounded.reviewId.trim() : null;
    const declaredReplyTo =
      typeof bounded?.replyTo === 'string' && bounded.replyTo.trim() ? bounded.replyTo.trim() : null;
    const activeReviewId =
      declaredReviewId && this._reviewSession?.reviews?.has(declaredReviewId)
        ? declaredReviewId
        : null;
    if (declaredReviewId) {
      this._runDeclaredReviewId.set(record.runId, declaredReviewId);
    }

    if (record.childSessionId && runCompletedCleanly) {
      const runEndMs = record.endedAt ? Date.parse(record.endedAt) : NaN;
      for (const pm of this.peerMessages.values()) {
        if (pm.recipientSessionId === record.childSessionId && pm.recipientObserved) {
          const obsMs = (pm.recipientObservedAt ?? pm.observedAt) ? Date.parse(pm.recipientObservedAt ?? pm.observedAt) : NaN;
          if (!Number.isNaN(runEndMs) && !Number.isNaN(obsMs) && runEndMs < obsMs) continue;
          if (!pm.recipientReplied || pm.recipientFollowUpRunId === record.runId) {
            pm.recipientFollowUpRunId = record.runId;
            if (record.hasObservedOutput) pm.followUpHasOutput = true;
            pm.followUpDeclaredReviewId = declaredReviewId ?? null;
            pm.followUpReplyTo = declaredReplyTo ?? null;
            this._reconcilePeerMessageReply(pm);
          }
        }
      }
    }

    if (
      this._reviewSession &&
      this._reviewHostToken &&
      runCompletedCleanly &&
      record.childSessionId &&
      activeReviewId
    ) {
      // Correlate ONLY messages sent by this child during this exact run or explicitly tagged with this reviewId.
      const sentMessageIds = [];
      for (const pm of this.peerMessages.values()) {
        if (pm.senderSessionId !== record.childSessionId) continue;
        if (pm.senderRunId === record.runId) {
          if (!pm.reviewId) pm.reviewId = activeReviewId;
          this._reconcilePeerMessageReply(pm);
          if (pm.messageId) sentMessageIds.push(pm.messageId);
        } else if (pm.reviewId === activeReviewId && pm.messageId) {
          this._reconcilePeerMessageReply(pm);
          sentMessageIds.push(pm.messageId);
        }
      }
      const deliveryProof =
        sentMessageIds.length > 0
          ? this.getPeerDeliveryProof({
              parentSessionId: this.parentSessionId,
              senderSessionId: record.childSessionId,
              messageIds: sentMessageIds,
              reviewId: activeReviewId,
            })
          : { sendSucceeded: false, recipientObserved: false, recipientReplied: false, recipientReplyStatus: 'no_reply', recipientFollowUpRunId: null, replyRunId: null };
      const reviewRec = this._reviewSession.reviews.get(activeReviewId);
      const targetDeliveryInfo = this.inspectTargetDeliveryToSession({
        sessionId: record.childSessionId,
        reviewId: activeReviewId,
        targetKey: reviewRec?.targetKey ?? null,
        targetKind: reviewRec?.targetSnapshot?.kind ?? null,
        targetResultId: reviewRec?.targetSnapshot?.resultId ?? null,
        targetContentHash: reviewRec?.targetSnapshot?.contentHash ?? null,
        targetPlanObjective: reviewRec?.targetSnapshot?.objective ?? null,
        targetPlanAcceptance: reviewRec?.targetSnapshot?.acceptance ?? null,
        targetPlanConstraints: reviewRec?.targetSnapshot?.constraints ?? null,
        reviewScope: reviewRec?.scope ?? null,
        targetDeliverableSummary: reviewRec?.targetSnapshot?.summary ?? null,
        targetStructuredOutput: reviewRec?.targetSnapshot?.structuredOutput ?? null,
        targetExperienceText: reviewRec?.targetSnapshot?.interpretationDescription ?? reviewRec?.targetSnapshot?.observedResultDescription ?? null,
      });
      const targetDeliveryObserved = targetDeliveryInfo.targetVersionDelivered;
      this._reviewSession.recordHostObservedJudgment(this._reviewHostToken, {
        reviewId: activeReviewId,
        stance: typeof bounded.stance === 'string' ? bounded.stance : 'comment',
        summary: typeof bounded.summary === 'string' ? bounded.summary : '',
        reasoning: typeof bounded.reasoning === 'string' ? bounded.reasoning : '',
        checkedScope: bounded.checkedScope ?? null,
        evidenceRefs: Array.isArray(bounded.evidenceRefs) ? bounded.evidenceRefs : [],
        dissentRef: bounded.dissentRef ?? null,
        suggestedAction: bounded.suggestedAction ?? null,
        structured: bounded,
        hostMetadata: {
          authorSessionId: record.childSessionId,
          authorName: record.agentName ?? null,
          runId: record.runId,
          sentMessageIds,
          targetInvited: targetDeliveryInfo.invited,
          targetDeliveryObserved,
          targetDeliveredScopes: targetDeliveryInfo.deliveredScopes,
          targetDeliveryReason: targetDeliveryInfo.reason,
          deliveryProof: {
            sendSucceeded: deliveryProof.sendSucceeded,
            recipientObserved: deliveryProof.recipientObserved,
            recipientFollowUpRunId: deliveryProof.recipientFollowUpRunId ?? null,
            recipientReplyStatus: deliveryProof.recipientReplyStatus ?? 'no_reply',
            recipientReplied: deliveryProof.recipientReplied,
            replyRunId: deliveryProof.replyRunId ?? null,
          },
        },
        opKey: 'host_end:' + record.runId + ':' + activeReviewId,
      });
    }
    return record;
  }

  /**
   * Record a verified name -> childSessionId resolution (e.g. from `ctx.subagents.resolveName`).
   */
  registerNameResolution(agentName, childSessionId) {
    if (!agentName || !childSessionId) return;
    if (!this.nameToSessionIds.has(agentName)) {
      this.nameToSessionIds.set(agentName, new Set());
    }
    this.nameToSessionIds.get(agentName).add(childSessionId);

    for (const receipt of this.receipts.values()) {
      if (receipt.agentName === agentName) {
        this._reconcileReceiptWithRuns(receipt);
      }
    }
  }

  _linkRunSession(record) {
    if (!record.childSessionId) return;
    if (!this.childSessionToRuns.has(record.childSessionId)) {
      this.childSessionToRuns.set(record.childSessionId, new Set());
    }
    this.childSessionToRuns.get(record.childSessionId).add(record.runId);
    if (record.agentName) {
      this.registerNameResolution(record.agentName, record.childSessionId);
    }
  }

  _advanceLifecycleFromRun(asgn, runRecord) {
    if (runRecord?.state === 'ended' && ['planned', 'activation_acknowledged', 'started'].includes(asgn.lifecycleState)) {
      asgn.lifecycleState = 'ended';
    } else if (runRecord?.state === 'started' && ['planned', 'activation_acknowledged'].includes(asgn.lifecycleState)) {
      asgn.lifecycleState = 'started';
    }
  }

  _evictReceiptIfOverLimit() {
    while (this.receipts.size > MAX_OBSERVED_RECEIPTS) {
      let victimKey = null;
      for (const [k, r] of this.receipts.entries()) {
        if (!r.boundAssignmentId) {
          victimKey = k;
          break;
        }
      }
      if (victimKey === null) victimKey = this.receipts.keys().next().value;
      this.receipts.delete(victimKey);
      this._dispatchTexts.delete(victimKey);
    }
  }

  _evictRunIfOverLimit() {
    while (this.runs.size > MAX_OBSERVED_RUNS) {
      let victimKey = null;
      for (const [k, r] of this.runs.entries()) {
        if (r.state === 'ended') {
          victimKey = k;
          break;
        }
      }
      if (victimKey === null) victimKey = this.runs.keys().next().value;
      const victim = this.runs.get(victimKey);
      this.runs.delete(victimKey);
      if (victim?.childSessionId) {
        const set = this.childSessionToRuns.get(victim.childSessionId);
        if (set) {
          set.delete(victimKey);
          if (set.size === 0) this.childSessionToRuns.delete(victim.childSessionId);
        }
      }
    }
  }

  _reconcileReceiptWithRuns(receipt) {
    if (!receipt.agentName) return;
    const mapped = this.nameToSessionIds.get(receipt.agentName);
    if (mapped && mapped.size === 1) {
      const [sessionId] = [...mapped];
      receipt.resolvedChildSessionId = sessionId;
      const runIds = this.childSessionToRuns.get(sessionId);
      receipt.correlatedRunIds = runIds ? [...runIds] : [];
    } else if (mapped && mapped.size > 1 && !receipt.boundAssignmentId) {
      receipt.resolvedChildSessionId = null;
      receipt.correlatedRunIds = [];
    }
  }

  _syncAssignmentsFromRun(runRecord) {
    if (this.parentSessionId && runRecord.parentSessionId && runRecord.parentSessionId !== this.parentSessionId) {
      return;
    }
    for (const asgn of this.assignments.values()) {
      if (!runRecord.childSessionId || asgn.childSessionId !== runRecord.childSessionId) continue;
      if (!asgn.runIds.includes(runRecord.runId)) {
        asgn.runIds.push(runRecord.runId);
      }
      this._advanceLifecycleFromRun(asgn, runRecord);
    }
  }

  _isSameParentTree(parentSessionId) {
    return !this.parentSessionId || !parentSessionId || parentSessionId === this.parentSessionId;
  }

  _isRunInterrupted(runRec) {
    if (!runRec) return false;
    if (runRec.agentName && this.interruptRequests.get(runRec.agentName)?.accepted) return true;
    if (typeof runRec.stopReason === 'string' && /abort|interrupt|error|cancel/i.test(runRec.stopReason)) return true;
    return false;
  }

  _findBoundAssignment({ runId = null, receiptRef = null } = {}) {
    if (receiptRef) {
      const rcpt = this.receipts.get(receiptRef);
      if (rcpt?.boundAssignmentId) return this.assignments.get(rcpt.boundAssignmentId) ?? null;
    }
    if (runId) {
      for (const a of this.assignments.values()) {
        if (a.runIds.includes(runId)) return a;
      }
    }
    return null;
  }

  _checkLiveTaskValidity(plan, asgn) {
    if (!plan) return { ok: true, liveTask: null };
    const liveTask = (plan.tasks ?? []).find((t) => t.id === asgn.taskId) ?? null;
    if (!liveTask) {
      return {
        ok: false,
        code: 'TASK_REMOVED_FROM_PLAN',
        error: `Task '${asgn.taskId}' was removed from plan '${asgn.planId}' and can no longer be verified or accepted.`,
      };
    }
    const liveTaskRev = liveTask.taskRevision ?? 1;
    const asgnTaskRev = asgn.taskRevision ?? 1;
    if (liveTaskRev !== asgnTaskRev || liveTask.owner !== asgn.roleId || liveTask.output !== asgn.expectedOutput) {
      return {
        ok: false,
        code: 'STALE_TASK_REVISION',
        error: `Task '${asgn.taskId}' changed (taskRevision ${asgnTaskRev} -> ${liveTaskRev}, owner/output updated); re-confirm or re-assign before verifying or accepting.`,
      };
    }
    return { ok: true, liveTask };
  }

  _collectConflictingFields(target) {
    const conflicts = [];
    for (const [f, st] of Object.entries(target.fieldVerification ?? {})) {
      if (st?.status === 'conflicting') conflicts.push(f);
    }
    return conflicts;
  }

  verifyDissentProvenance(planId, dissent = {}) {
    const claimedSession = typeof dissent.sourceSessionId === 'string' && dissent.sourceSessionId.trim() ? dissent.sourceSessionId.trim() : null;
    const claimedRun = typeof dissent.sourceRunId === 'string' && dissent.sourceRunId.trim() ? dissent.sourceRunId.trim() : null;
    const claimedRcpt = typeof dissent.sourceReceiptRef === 'string' && dissent.sourceReceiptRef.trim() ? dissent.sourceReceiptRef.trim() : null;
    const claimedResult = typeof dissent.targetResultId === 'string' && dissent.targetResultId.trim() ? dissent.targetResultId.trim() : null;

    if (!claimedSession && !claimedRun && !claimedRcpt && !claimedResult) {
      return { provenanceStatus: 'coordinator_note', verified: false, unverifiedRefs: [], deliveryReceiptRef: null };
    }

    const unverifiedRefs = [];
    if (claimedSession) {
      const knownSession =
        this.childSessionToRuns.has(claimedSession) ||
        (this.parentSessionId && claimedSession === this.parentSessionId);
      if (!knownSession) unverifiedRefs.push('sourceSessionId');
    }
    if (claimedRun) {
      const runRec = this.runs.get(claimedRun);
      if (!runRec || !this._isSameParentTree(runRec.parentSessionId)) {
        unverifiedRefs.push('sourceRunId');
      } else if (claimedSession && runRec.childSessionId && runRec.childSessionId !== claimedSession) {
        unverifiedRefs.push('sourceRunId_session_mismatch');
      }
    }
    if (claimedRcpt) {
      const rcpt = this.receipts.get(claimedRcpt);
      if (!rcpt || !this._isSameParentTree(rcpt.parentSessionId)) {
        unverifiedRefs.push('sourceReceiptRef');
      }
    }
    if (claimedResult) {
      let foundResult = false;
      for (const a of this.assignments.values()) {
        if (a.planId !== planId) continue;
        if (a.deliverables.some((d) => d.resultId === claimedResult) || a.staleResults.some((d) => d.resultId === claimedResult)) {
          foundResult = true;
          break;
        }
      }
      if (!foundResult) unverifiedRefs.push('targetResultId');
    }

    const matchingDelivery = this.messageDeliveries.find(
      (m) =>
        (claimedResult && m.referencedIds.includes(claimedResult)) ||
        (dissent.id && m.referencedIds.includes(dissent.id))
    );

    if (unverifiedRefs.length > 0) {
      return {
        provenanceStatus: 'unverified_source',
        verified: false,
        unverifiedRefs,
        deliveryReceiptRef: matchingDelivery?.receiptRef ?? null,
      };
    }
    return {
      provenanceStatus: 'verified_participant',
      verified: true,
      unverifiedRefs: [],
      deliveryReceiptRef: matchingDelivery?.receiptRef ?? null,
    };
  }

  _validateBoundVerification({ asgn, target, verificationRef, activeGoalVersion, plan = null, requiredFields = null }) {
    if (typeof verificationRef !== 'string' || !verificationRef.trim()) {
      return {
        ok: false,
        code: 'MISSING_VERIFICATION_EVIDENCE',
        error: 'independent_verification requires a bound verificationId from record_verification (Path A) or compare_deliverables (Path B).',
      };
    }
    const verif = this.verifications.get(verificationRef);
    if (!verif) {
      return {
        ok: false,
        code: 'MISSING_VERIFICATION_EVIDENCE',
        error: `Verification reference '${verificationRef}' is not a bound deliverable verification record. Bare runId/receiptRef cannot prove deliverable correctness.`,
      };
    }
    if (verif.planId !== asgn.planId) {
      return {
        ok: false,
        code: 'UNRELATED_VERIFIER_SCOPE',
        error: `Verification '${verificationRef}' belongs to plan '${verif.planId}', not '${asgn.planId}'.`,
      };
    }
    const taskCheck = this._checkLiveTaskValidity(plan, asgn);
    if (!taskCheck.ok) return taskCheck;

    if (verif.goalVersion !== target.goalVersion || target.goalVersion < activeGoalVersion) {
      return {
        ok: false,
        code: 'STALE_VERIFIER_GOAL_VERSION',
        error: `Verification '${verificationRef}' is bound to goalVersion ${verif.goalVersion}, not active deliverable goalVersion ${target.goalVersion}.`,
      };
    }
    if (verif.taskRevision != null && verif.taskRevision !== (asgn.taskRevision ?? 1)) {
      return {
        ok: false,
        code: 'STALE_TASK_REVISION',
        error: `Verification '${verificationRef}' is bound to taskRevision ${verif.taskRevision}, not current ${asgn.taskRevision ?? 1}.`,
      };
    }
    if (verif.kind === 'comparison' && verif.inputIdentity !== 'same') {
      return {
        ok: false,
        code: 'INPUT_IDENTITY_UNVERIFIED',
        inputIdentity: verif.inputIdentity ?? 'unknown',
        error: `Comparison '${verificationRef}' has inputIdentity='${verif.inputIdentity ?? 'unknown'}' and cannot support independent_verification.`,
      };
    }
    if (verif.passed !== true) {
      return {
        ok: false,
        code: 'VERIFICATION_FAILED',
        error: `Verification '${verificationRef}' did not pass and cannot support acceptance.`,
      };
    }
    if (verif.independentEvidence === false) {
      return {
        ok: false,
        code: 'UNCORROBORATED_COORDINATOR_TRANSCRIPTION',
        error: `Verification '${verificationRef}' relies on uncorroborated coordinator transcription and cannot support independent_verification.`,
      };
    }
    if (verif.kind === 'attestation') {
      if (
        verif.assignmentId !== asgn.assignmentId ||
        verif.taskId !== asgn.taskId ||
        verif.resultId !== target.resultId ||
        verif.contentHash !== target.contentHash
      ) {
        return {
          ok: false,
          code: 'VERIFICATION_CONTENT_MISMATCH',
          error: `Attestation '${verificationRef}' does not match current deliverable '${target.resultId}' (task/contentHash mismatch).`,
        };
      }
    } else if (verif.kind === 'comparison') {
      const matchesSide = (side) =>
        side &&
        side.assignmentId === asgn.assignmentId &&
        side.taskId === asgn.taskId &&
        side.resultId === target.resultId &&
        side.contentHash === target.contentHash;
      if (!matchesSide(verif.primary) && !matchesSide(verif.peer)) {
        return {
          ok: false,
          code: 'VERIFICATION_CONTENT_MISMATCH',
          error: `Comparison '${verificationRef}' does not match current deliverable '${target.resultId}' (task/contentHash mismatch).`,
        };
      }
    } else {
      return { ok: false, code: 'MISSING_VERIFICATION_EVIDENCE', error: 'Unknown verification record kind.' };
    }

    // Conflict invalidation: an older passing proof cannot override a newer conflict on this deliverable.
    if ((target.lastConflictSeq ?? 0) > 0 && (verif.seq ?? 0) < target.lastConflictSeq) {
      return {
        ok: false,
        code: 'VERIFICATION_SUPERSEDED_BY_CONFLICT',
        error: `Verification '${verificationRef}' predates a newer conflict (${target.lastConflictVerificationId}) on deliverable '${target.resultId}' and cannot restore acceptance.`,
      };
    }

    const conflictingFields = this._collectConflictingFields(target);
    if (conflictingFields.length > 0) {
      return {
        ok: false,
        code: 'UNRESOLVED_FIELD_CONFLICT',
        conflictingFields,
        error: `Deliverable '${target.resultId}' still has unresolved field conflict(s): ${conflictingFields.join(', ')}.`,
      };
    }

    // Coverage check: full acceptance requires every required field (or every structuredOutput key) to be verified.
    const liveReqFields =
      Array.isArray(requiredFields) && requiredFields.length > 0
        ? requiredFields
        : Array.isArray(taskCheck.liveTask?.requiredFields) && taskCheck.liveTask.requiredFields.length > 0
          ? taskCheck.liveTask.requiredFields
          : target.structuredOutput && typeof target.structuredOutput === 'object'
            ? Object.keys(target.structuredOutput)
            : [];
    if (liveReqFields.length > 0) {
      const covered = new Set(verif.coveredFields ?? []);
      const missing = liveReqFields.filter((f) => {
        if (covered.has(f) || covered.has('$root')) return false;
        const fv = target.fieldVerification?.[f];
        return !(fv && fv.status === 'verified' && (fv.seq ?? 0) >= (target.lastConflictSeq ?? 0));
      });
      if (missing.length > 0) {
        return {
          ok: false,
          code: 'INCOMPLETE_VERIFICATION_COVERAGE',
          coveredFields: [...covered],
          uncoveredFields: missing,
          error: `Verification '${verificationRef}' only covers partial fields; uncovered required field(s): ${missing.join(', ')}.`,
        };
      }
    }

    return { ok: true, verif };
  }

  /**
   * Shared single-source-of-truth live validity query for both acceptance and ReviewSession Tier 3.
   */
  getValidVerificationForDeliverable({ assignmentId, resultId, plan = null, expectedContentHash = null } = {}) {
    const asgn = this.assignments.get(assignmentId);
    if (!asgn) return { valid: false, verificationId: null, reason: 'assignment_not_found' };
    const target = asgn.deliverables.find((d) => d.resultId === resultId);
    if (!target) return { valid: false, verificationId: null, reason: 'deliverable_not_found' };
    if (expectedContentHash && target.contentHash !== expectedContentHash) {
      return { valid: false, verificationId: null, reason: 'content_hash_changed' };
    }
    const taskCheck = this._checkLiveTaskValidity(plan, asgn);
    if (!taskCheck.ok) {
      return { valid: false, verificationId: null, reason: taskCheck.code };
    }
    const activeGoalVersion = plan?.goal?.version ?? asgn.goalVersion;
    if (target.goalVersion < activeGoalVersion) {
      return { valid: false, verificationId: null, reason: 'stale_goal_version' };
    }
    const conflictingFields = this._collectConflictingFields(target);
    if (conflictingFields.length > 0) {
      return { valid: false, verificationId: null, reason: 'unresolved_field_conflict', conflictingFields };
    }

    // Search newest-first so latest valid independent verification is returned
    const entries = [...this.verifications.entries()].reverse();
    for (const [vid, rec] of entries) {
      if (rec.passed !== true || rec.independentEvidence !== true) continue;
      if ((target.lastConflictSeq ?? 0) > 0 && (rec.seq ?? 0) < target.lastConflictSeq) continue;
      if (rec.goalVersion !== target.goalVersion) continue;
      if (rec.taskRevision != null && rec.taskRevision !== (asgn.taskRevision ?? 1)) continue;
      if (rec.kind === 'comparison') {
        if (rec.inputIdentity !== 'same') continue;
        const matchesSide = (side) =>
          side &&
          side.assignmentId === asgn.assignmentId &&
          side.taskId === asgn.taskId &&
          side.resultId === target.resultId &&
          side.contentHash === target.contentHash;
        if (!matchesSide(rec.primary) && !matchesSide(rec.peer)) continue;
        return {
          valid: true,
          verificationId: vid,
          kind: 'comparison',
          coveredFields: [...(rec.coveredFields ?? [])],
          uncoveredFields: [...(rec.uncoveredFields ?? [])],
          coverageScope: rec.coverageScope ?? 'full',
          inputIdentity: rec.inputIdentity,
          computedFacts: rec.computedFacts ?? {
            reportedValuesEqual: Boolean(rec.valuesMatch),
            inputIdentity: rec.inputIdentity,
            coveredFields: [...(rec.coveredFields ?? [])],
            uncoveredFields: [...(rec.uncoveredFields ?? [])],
            conflictingFields: [...(rec.conflictingFields ?? [])],
          },
          postHocAnalysis: rec.postHocAnalysis ?? {
            usedPostHocProjection: false,
            recomputedValuesMatch: Boolean(rec.valuesMatch),
            projectionsApplied: rec.projectionsApplied ?? [],
            disallowedFields: [],
          },
          taskAcceptance: rec.taskAcceptance ?? {
            eligible: true,
            reason: 'independent_verification_eligible',
          },
        };
      }
      if (rec.kind === 'attestation') {
        if (
          rec.assignmentId !== asgn.assignmentId ||
          rec.taskId !== asgn.taskId ||
          rec.resultId !== target.resultId ||
          rec.contentHash !== target.contentHash
        ) {
          continue;
        }
        return {
          valid: true,
          verificationId: vid,
          kind: 'attestation',
          coveredFields: [...(rec.coveredFields ?? [])],
          uncoveredFields: [...(rec.uncoveredFields ?? [])],
          coverageScope: rec.coverageScope ?? 'full',
          inputIdentity: 'same',
          computedFacts: {
            reportedValuesEqual: true,
            inputIdentity: 'same',
            coveredFields: [...(rec.coveredFields ?? [])],
            uncoveredFields: [...(rec.uncoveredFields ?? [])],
            conflictingFields: [...(rec.conflictingFields ?? [])],
          },
          postHocAnalysis: {
            usedPostHocProjection: false,
            recomputedValuesMatch: true,
            projectionsApplied: [],
            disallowedFields: [],
          },
          taskAcceptance: {
            eligible: true,
            reason: 'independent_verification_eligible',
          },
        };
      }
    }
    return {
      valid: false,
      verificationId: null,
      reason: 'no_valid_independent_verification',
      taskAcceptance: { eligible: false, reason: 'no_valid_independent_verification' },
    };
  }

  /**
   * Path A: Record an independent verifier attestation bound to a specific deliverable's
   * resultId, contentHash, taskId, and goalVersion, backed by an observed independent run/receipt.
   */
  recordVerificationAttestation({
    assignmentId,
    resultId,
    verifierRunId = null,
    verifierReceiptRef = null,
    verifierRole = null,
    checks = [],
    passed,
    summary = '',
    currentPlanGoalVersion = null,
    goalVersionCreatedAt = null,
    planStatus = null,
    plan = null,
  } = {}) {
    const asgn = this.assignments.get(assignmentId);
    if (!asgn) return fail('ASSIGNMENT_NOT_FOUND', `Assignment '${assignmentId}' not found.`);
    if (planStatus === 'closed') {
      return fail('PLAN_CLOSED', `Plan '${asgn.planId}' is closed; cannot record verification.`, { assignmentId });
    }
    const taskCheck = this._checkLiveTaskValidity(plan, asgn);
    if (!taskCheck.ok) {
      return fail(taskCheck.code, taskCheck.error, { assignmentId, resultId });
    }
    const target = asgn.deliverables.find((d) => d.resultId === resultId);
    if (!target) {
      return fail('DELIVERABLE_NOT_FOUND', `Deliverable '${resultId}' not found on assignment '${assignmentId}'.`, { assignmentId, resultId });
    }
    const activeGoalVersion = currentPlanGoalVersion ?? plan?.goal?.version ?? asgn.goalVersion;
    if (target.goalVersion < activeGoalVersion) {
      return fail('STALE_GOAL_VERSION', `Deliverable '${resultId}' belongs to stale goalVersion ${target.goalVersion}; active is ${activeGoalVersion}.`, { assignmentId, resultId });
    }
    if (!target.hasExternalEvidence) {
      return fail('MISSING_PRODUCER_EVIDENCE', `Deliverable '${resultId}' has no observed producer execution evidence.`, { assignmentId, resultId });
    }
    if (typeof passed !== 'boolean') {
      return fail('INVALID_VERIFICATION_RESULT', 'record_verification requires explicit boolean passed.', { assignmentId, resultId });
    }
    if (!Array.isArray(checks) || checks.length === 0) {
      return fail('MISSING_VERIFICATION_CHECKS', 'record_verification requires a non-empty structured checks array.', { assignmentId, resultId });
    }

    if (passed === true && checks.some((c) => c?.passed === false)) {
      return fail('INCONSISTENT_VERIFICATION_CHECKS', 'Cannot mark attestation passed: true when one or more checks failed.', { assignmentId, resultId });
    }
    const normalizedChecks = [];
    for (const c of checks) {
      const checkName = typeof c?.name === 'string' ? c.name.trim() : typeof c?.check === 'string' ? c.check.trim() : '';
      const fieldKey = typeof c?.field === 'string' && c.field.trim() ? c.field.trim() : checkName;
      if (!checkName || typeof c?.passed !== 'boolean') {
        return fail('INVALID_VERIFICATION_CHECKS', 'Each check item requires a non-empty name/check and boolean passed.', { assignmentId, resultId });
      }
      const op = c.op ?? 'eq';
      let effectiveActual = c.actual;
      // A2: bind check actual value against the deliverable's own structuredOutput!
      if (target.structuredOutput && typeof target.structuredOutput === 'object' && fieldKey) {
        const targetField = extractFieldPath(target.structuredOutput, fieldKey);
        if (targetField.found) {
          if (effectiveActual !== undefined && !isDeepStrictEqual(effectiveActual, targetField.value)) {
            return fail(
              'VERIFICATION_TARGET_VALUE_MISMATCH',
              `Check '${checkName}' claims actual=${JSON.stringify(effectiveActual)}, but deliverable '${resultId}' holds ${JSON.stringify(targetField.value)} for '${fieldKey}'.`,
              { assignmentId, resultId, field: fieldKey, deliverableValue: targetField.value, claimedActual: effectiveActual }
            );
          }
          if (effectiveActual === undefined) effectiveActual = targetField.value;
        }
      }
      // A1: compute equality/comparison instead of trusting caller-supplied passed: true!
      let computedPassed = c.passed;
      if (c.expected !== undefined && effectiveActual !== undefined) {
        const cmp = evaluateCheckComparison(c.expected, effectiveActual, op);
        if (cmp !== null) {
          if (c.passed === true && cmp === false) {
            return fail(
              'INCONSISTENT_VERIFICATION_CHECKS',
              `Check '${checkName}' marked passed: true, but computed ${op}(actual=${JSON.stringify(effectiveActual)}, expected=${JSON.stringify(c.expected)}) is false.`,
              { assignmentId, resultId, field: fieldKey, expected: c.expected, actual: effectiveActual, op }
            );
          }
          computedPassed = cmp;
        }
      }
      normalizedChecks.push({
        name: checkName,
        field: fieldKey,
        op,
        passed: computedPassed,
        ...(c.expected !== undefined ? { expected: c.expected } : {}),
        ...(effectiveActual !== undefined ? { actual: effectiveActual } : {}),
        ...(c.detail ? { detail: String(c.detail) } : {}),
      });
    }
    if (passed === true && normalizedChecks.some((c) => c.passed !== true)) {
      return fail('INCONSISTENT_VERIFICATION_CHECKS', 'Cannot mark attestation passed: true when one or more checks failed.', { assignmentId, resultId });
    }

    const producerSession = target.producerChildSessionId ?? asgn.childSessionId ?? null;
    let resolvedVerifierSession = null;
    let observedRun = null;
    let observedRcpt = null;

    if (typeof verifierRunId === 'string' && verifierRunId.trim()) {
      observedRun = this.runs.get(verifierRunId);
      if (!observedRun || !this._isSameParentTree(observedRun.parentSessionId)) {
        return fail('UNOBSERVED_VERIFIER_RUN', `Verifier run '${verifierRunId}' was not observed in this parent tree.`, { assignmentId, resultId });
      }
      if (this._isRunInterrupted(observedRun)) {
        return fail('VERIFIER_RUN_INTERRUPTED', `Verifier run '${verifierRunId}' was interrupted or aborted and cannot attest correctness.`, { assignmentId, resultId });
      }
      if (verifierRunId === target.producerRunId || (producerSession && observedRun.childSessionId && observedRun.childSessionId === producerSession)) {
        return fail('NON_INDEPENDENT_VERIFIER', 'Verifier run must be distinct from the deliverable producer.', { assignmentId, resultId });
      }
      resolvedVerifierSession = observedRun.childSessionId ?? null;
    }

    if (typeof verifierReceiptRef === 'string' && verifierReceiptRef.trim()) {
      observedRcpt = this.receipts.get(verifierReceiptRef);
      if (!observedRcpt || observedRcpt.isError || !this._isSameParentTree(observedRcpt.parentSessionId)) {
        return fail('UNOBSERVED_VERIFIER_RECEIPT', `Verifier receipt '${verifierReceiptRef}' was not observed cleanly in this parent tree.`, { assignmentId, resultId });
      }
      if (asgn.boundReceiptRefs.includes(observedRcpt.receiptRef)) {
        return fail('NON_INDEPENDENT_VERIFIER', 'Verifier receipt cannot be the producer assignment receipt.', { assignmentId, resultId });
      }
      if (producerSession && observedRcpt.resolvedChildSessionId && observedRcpt.resolvedChildSessionId === producerSession) {
        return fail('NON_INDEPENDENT_VERIFIER', 'Verifier receipt resolved to the same child session as the producer.', { assignmentId, resultId });
      }
      if (observedRun && observedRcpt.resolvedChildSessionId && observedRun.childSessionId && observedRcpt.resolvedChildSessionId !== observedRun.childSessionId) {
        return fail('VERIFIER_IDENTITY_MISMATCH', 'verifierRunId and verifierReceiptRef resolve to different child sessions.', { assignmentId, resultId });
      }
      resolvedVerifierSession = resolvedVerifierSession ?? observedRcpt.resolvedChildSessionId ?? null;
      if (!observedRun && observedRcpt.correlatedRunIds?.length > 0) {
        observedRun = this.runs.get(observedRcpt.correlatedRunIds.at(-1)) ?? null;
      }
    }

    if (!observedRun && !observedRcpt) {
      return fail('MISSING_VERIFIER_PROVENANCE', 'record_verification requires an observed verifierRunId or verifierReceiptRef.', { assignmentId, resultId });
    }

    // Scope check: verifier bound to another plan or older goalVersion cannot verify this deliverable.
    const verifierAsgn = this._findBoundAssignment({ runId: observedRun?.runId ?? verifierRunId, receiptRef: verifierReceiptRef });
    if (verifierAsgn) {
      if (verifierAsgn.planId !== asgn.planId) {
        return fail('UNRELATED_VERIFIER_SCOPE', `Verifier belongs to unrelated plan '${verifierAsgn.planId}', not '${asgn.planId}'.`, { assignmentId, resultId });
      }
      if (verifierAsgn.goalVersion !== target.goalVersion) {
        return fail('STALE_VERIFIER_GOAL_VERSION', `Verifier assignment is at goalVersion ${verifierAsgn.goalVersion}, cannot verify goalVersion ${target.goalVersion}.`, { assignmentId, resultId });
      }
    }
    if (target.goalVersion > 1 && goalVersionCreatedAt) {
      const goalTs = Date.parse(goalVersionCreatedAt);
      if (Number.isFinite(goalTs)) {
        const runEndTs = observedRun?.endedAt ? Date.parse(observedRun.endedAt) : null;
        const rcptTs = observedRcpt?.ts ? Date.parse(observedRcpt.ts) : null;
        if ((runEndTs !== null && runEndTs < goalTs) || (rcptTs !== null && rcptTs < goalTs)) {
          return fail(
            'STALE_VERIFIER_GOAL_VERSION',
            `Verifier run/receipt predates goalVersion ${target.goalVersion} and cannot verify the updated goal.`,
            { assignmentId, resultId, goalVersion: target.goalVersion }
          );
        }
      }
    }

    // A3: Verify that the verifier actually observed/corroborated the checked values (reject unrelated NO_CSV runs).
    let independentEvidence = true;
    let evidenceKind = 'host_observed_attestation';
    const uncorroboratedChecks = [];
    if (passed === true) {
      if (!observedRun || !observedRun.hasObservedOutput) {
        independentEvidence = false;
        evidenceKind = 'coordinator_transcription';
      } else {
        for (const chk of normalizedChecks) {
          if (chk.expected !== undefined) {
            const corr = corroborateFieldAgainstObservedRun(observedRun, chk.field, chk.expected);
            if (!corr.corroborated) {
              uncorroboratedChecks.push(chk.name);
            }
          } else {
            const targetRefMatched =
              observedRun.observedReferencedIds?.includes(target.resultId) ||
              observedRun.observedReferencedIds?.includes(target.contentHash) ||
              observedRcpt?.referencedIds?.includes(target.resultId) ||
              observedRcpt?.referencedIds?.includes(target.contentHash);
            if (!targetRefMatched) {
              uncorroboratedChecks.push(chk.name);
            }
          }
        }
        if (uncorroboratedChecks.length > 0) {
          return fail(
            'UNCORROBORATED_VERIFIER_OUTPUT',
            `Verifier run '${observedRun.runId}' observed output does not corroborate check(s): ${uncorroboratedChecks.join(', ')}.`,
            { assignmentId, resultId, verifierRunId: observedRun.runId, uncorroboratedChecks }
          );
        }
      }
    }

    const seq = ++this._verifSeq;
    const verificationId = makeId('verif');
    const nowIso = new Date().toISOString();
    const coveredFields = normalizedChecks.map((c) => c.field).filter(Boolean);
    const allFields = target.structuredOutput && typeof target.structuredOutput === 'object' ? Object.keys(target.structuredOutput) : [];
    const uncoveredFields = allFields.filter((f) => !coveredFields.includes(f));

    target.fieldVerification = target.fieldVerification ?? {};
    for (const chk of normalizedChecks) {
      if (!chk.field) continue;
      if (chk.passed !== true || !passed) {
        target.fieldVerification[chk.field] = { status: 'conflicting', verificationId, seq, ts: nowIso };
      } else if (independentEvidence) {
        target.fieldVerification[chk.field] = { status: 'verified', verificationId, seq, ts: nowIso };
      }
    }
    if (!passed) {
      target.lastConflictSeq = seq;
      target.lastConflictVerificationId = verificationId;
    }
    const conflictingFields = this._collectConflictingFields(target);
    const coverageScope =
      conflictingFields.length > 0
        ? 'partial_with_conflicts'
        : uncoveredFields.length > 0
          ? 'partial'
          : 'full';

    const record = Object.freeze({
      kind: 'attestation',
      seq,
      verificationId,
      planId: asgn.planId,
      assignmentId: asgn.assignmentId,
      taskId: asgn.taskId,
      taskRevision: asgn.taskRevision ?? 1,
      resultId: target.resultId,
      contentHash: target.contentHash,
      goalVersion: target.goalVersion,
      verifierRunId: observedRun?.runId ?? null,
      verifierReceiptRef: observedRcpt?.receiptRef ?? null,
      verifierSessionId: resolvedVerifierSession,
      verifierRole: verifierRole ?? verifierAsgn?.roleId ?? null,
      checks: normalizedChecks,
      passed,
      independentEvidence,
      evidenceKind,
      coveredFields,
      uncoveredFields,
      conflictingFields,
      coverageScope,
      summaryVerified: false,
      verifiedSummary: formatVerifiedSummary(target.structuredOutput, coveredFields),
      summary: String(summary || '').slice(0, 500),
      recordedAt: nowIso,
    });
    this.verifications.set(verificationId, record);

    if (!passed) {
      target.accepted = false;
      target.status = 'verification_failed';
      if (asgn.acceptance?.resultId === target.resultId) {
        asgn.acceptance = null;
        asgn.lifecycleState = 'result_received';
      }
    }

    return { ok: true, verificationId, passed, independentEvidence, evidenceKind, coverageScope, coveredFields, uncoveredFields, conflictingFields, verification: record };
  }

  /**
   * Path B: Trusted structured comparison between two independent deliverables from
   * two distinct observed sessions/runs for the same plan, goalVersion, and inputRef.
   */
  compareDeliverables({
    primaryAssignmentId,
    primaryResultId,
    peerAssignmentId,
    peerResultId,
    fields = null,
    assertions = null,
    currentPlanGoalVersion = null,
    goalVersionCreatedAt = null,
    planStatus = null,
    plan = null,
  } = {}) {
    const primaryAsgn = this.assignments.get(primaryAssignmentId);
    const peerAsgn = this.assignments.get(peerAssignmentId);
    if (!primaryAsgn) return fail('ASSIGNMENT_NOT_FOUND', `Primary assignment '${primaryAssignmentId}' not found.`);
    if (!peerAsgn) return fail('ASSIGNMENT_NOT_FOUND', `Peer assignment '${peerAssignmentId}' not found.`);
    if (planStatus === 'closed') {
      return fail('PLAN_CLOSED', `Plan '${primaryAsgn.planId}' is closed; cannot compare deliverables.`);
    }
    if (primaryAsgn.planId !== peerAsgn.planId) {
      return fail('UNRELATED_VERIFIER_SCOPE', `Cannot compare deliverables across different plans ('${primaryAsgn.planId}' vs '${peerAsgn.planId}').`);
    }
    const primaryTaskCheck = this._checkLiveTaskValidity(plan, primaryAsgn);
    if (!primaryTaskCheck.ok) return fail(primaryTaskCheck.code, primaryTaskCheck.error, { assignmentId: primaryAssignmentId });
    const peerTaskCheck = this._checkLiveTaskValidity(plan, peerAsgn);
    if (!peerTaskCheck.ok) return fail(peerTaskCheck.code, peerTaskCheck.error, { assignmentId: peerAssignmentId });

    const primary = primaryAsgn.deliverables.find((d) => d.resultId === primaryResultId);
    const peer = peerAsgn.deliverables.find((d) => d.resultId === peerResultId);
    if (!primary) return fail('DELIVERABLE_NOT_FOUND', `Primary deliverable '${primaryResultId}' not found.`);
    if (!peer) return fail('DELIVERABLE_NOT_FOUND', `Peer deliverable '${peerResultId}' not found.`);

    const activeGoalVersion = currentPlanGoalVersion ?? plan?.goal?.version ?? primaryAsgn.goalVersion;
    if (primary.goalVersion !== peer.goalVersion) {
      return fail('GOAL_VERSION_MISMATCH', `Deliverables have different goalVersions (${primary.goalVersion} vs ${peer.goalVersion}).`);
    }
    if (primary.goalVersion < activeGoalVersion) {
      return fail('STALE_GOAL_VERSION', `Deliverables belong to stale goalVersion ${primary.goalVersion}; active is ${activeGoalVersion}.`);
    }

    if (!primary.inputRef || !peer.inputRef) {
      return fail('MISSING_INPUT_REF', 'Both deliverables must declare a non-empty inputRef for structured comparison.');
    }
    if (primary.inputRef !== peer.inputRef) {
      return fail('INPUT_REF_MISMATCH', `Deliverables used different inputs ('${primary.inputRef}' vs '${peer.inputRef}').`);
    }

    // F2 / R2-R5: Determine verifiable inputIdentity ('same' | 'different' | 'unknown') beyond caller label
    let inputIdentity = 'unknown';
    let inputIdentityReason = 'label_only_unverified_input';
    let inputTransformBasis = null;
    let equivalenceClaim = null;
    if (primary.inputBindingReason === 'empty_input_material' || peer.inputBindingReason === 'empty_input_material') {
      inputIdentity = 'unknown';
      inputIdentityReason = 'empty_input_material_rejected';
    } else if (primary.inputMaterialHash && peer.inputMaterialHash) {
      if (primary.inputDeliveredVerified === false || peer.inputDeliveredVerified === false) {
        inputIdentity = 'different';
        inputIdentityReason = 'material_not_in_dispatched_prompt';
      } else if (primary.inputDeliveredVerified === 'partial' || peer.inputDeliveredVerified === 'partial') {
        inputIdentity = 'unknown';
        inputIdentityReason =
          primary.inputBindingReason === 'unbounded_freeform_fragment_only' ||
          peer.inputBindingReason === 'unbounded_freeform_fragment_only'
            ? 'unbounded_freeform_fragment_only'
            : 'partial_material_fragment_only';
      } else if (
        primary.inputDeliveredVerified === 'partial_authorized' &&
        peer.inputDeliveredVerified === 'partial_authorized' &&
        primary.inputMaterialHash === peer.inputMaterialHash
      ) {
        inputIdentity = 'partial_same';
        inputIdentityReason = 'verified_authorized_partial_material_match';
      } else if (primary.inputDeliveredVerified !== true || peer.inputDeliveredVerified !== true) {
        inputIdentity = 'unknown';
        inputIdentityReason = 'unverified_caller_hash_without_host_delivery';
      } else if (primary.inputMaterialHash === peer.inputMaterialHash) {
        inputIdentity = 'same';
        inputIdentityReason = 'verified_material_hash_match';
      } else {
        const claimedTransform =
          peer.inputTransform?.fromHash === primary.inputMaterialHash
            ? { side: 'peer', transform: peer.inputTransform }
            : primary.inputTransform?.fromHash === peer.inputMaterialHash
              ? { side: 'primary', transform: primary.inputTransform }
              : null;
        if (claimedTransform) {
          const op = claimedTransform.transform.op;
          const pRaw = this._registeredMaterials.get(primary.inputMaterialHash) ?? null;
          const qRaw = this._registeredMaterials.get(peer.inputMaterialHash) ?? null;
          const pNorm = op && pRaw != null ? applyDeterministicMaterialTransform(pRaw, op) : null;
          const qNorm = op && qRaw != null ? applyDeterministicMaterialTransform(qRaw, op) : null;
          if (pNorm !== null && qNorm !== null && pNorm === qNorm) {
            inputIdentity = 'same';
            inputIdentityReason = 'verified_equivalence_transform';
            inputTransformBasis = claimedTransform.transform.basis;
            equivalenceClaim = { ...claimedTransform.transform, verified: true };
          } else {
            inputIdentity = 'different';
            inputIdentityReason = 'unverified_equivalence_claim';
            equivalenceClaim = { ...claimedTransform.transform, verified: false };
          }
        } else {
          inputIdentity = 'different';
          inputIdentityReason = 'material_hash_mismatch';
        }
      }
    } else if (primary.inputMaterialHash || peer.inputMaterialHash) {
      inputIdentity = 'unknown';
      inputIdentityReason = 'incomplete_material_binding';
    } else {
      const pRcpt = primaryAsgn.boundReceiptRefs.length === 1 ? this.receipts.get(primaryAsgn.boundReceiptRefs[0]) : null;
      const qRcpt = peerAsgn.boundReceiptRefs.length === 1 ? this.receipts.get(peerAsgn.boundReceiptRefs[0]) : null;
      if (pRcpt?.promptDigest && qRcpt?.promptDigest && pRcpt.promptDigest === qRcpt.promptDigest) {
        inputIdentity = 'same';
        inputIdentityReason = 'identical_dispatch_prompt';
      }
    }

    const primarySession = primary.producerChildSessionId ?? primaryAsgn.childSessionId ?? null;
    const peerSession = peer.producerChildSessionId ?? peerAsgn.childSessionId ?? null;
    const primaryRun = primary.producerRunId ? this.runs.get(primary.producerRunId) : null;
    const peerRun = peer.producerRunId ? this.runs.get(peer.producerRunId) : null;

    if (!primary.hasExternalEvidence || !peer.hasExternalEvidence || !primarySession || !peerSession) {
      return fail('MISSING_PRODUCER_EVIDENCE', 'Both deliverables must be backed by observed independent executions.');
    }
    if (primarySession === peerSession || (primary.producerRunId && primary.producerRunId === peer.producerRunId)) {
      return fail('NON_INDEPENDENT_PRODUCERS', 'Compared deliverables must originate from two distinct observed child sessions.');
    }
    if (!this.childSessionToRuns.has(primarySession) || !this.childSessionToRuns.has(peerSession)) {
      return fail('UNOBSERVED_CHILD_SESSION', 'Both producer child sessions must have observed host runs in this context.');
    }
    if (this._isRunInterrupted(primaryRun) || this._isRunInterrupted(peerRun)) {
      return fail('VERIFIER_RUN_INTERRUPTED', 'An interrupted or aborted run cannot participate in independent comparison.');
    }
    if (primary.goalVersion > 1 && goalVersionCreatedAt) {
      const goalTs = Date.parse(goalVersionCreatedAt);
      if (Number.isFinite(goalTs)) {
        const pEnd = primaryRun?.endedAt ? Date.parse(primaryRun.endedAt) : null;
        const qEnd = peerRun?.endedAt ? Date.parse(peerRun.endedAt) : null;
        if ((pEnd !== null && pEnd < goalTs) || (qEnd !== null && qEnd < goalTs)) {
          return fail('STALE_VERIFIER_GOAL_VERSION', `A compared run predates goalVersion ${primary.goalVersion}.`);
        }
      }
    }

    if (primary.structuredOutput == null || peer.structuredOutput == null) {
      return fail('MISSING_STRUCTURED_OUTPUT', 'Both deliverables must provide structuredOutput for Path B comparison.');
    }

    const comparisons = [];
    const checkedPrimaryFields = [];
    const uncorroboratedSides = [];
    const projectionsApplied = [];
    const postHocDisallowedFields = [];
    const primaryContractTiming = this._getContractTimingForRun(primaryAsgn, primaryRun);
    const peerContractTiming = this._getContractTimingForRun(peerAsgn, peerRun);

    const checkSideCorroboration = (runRec, deliv, asgn, fieldName, val, sideLabel, contractTiming) => {
      if (!runRec || !runRec.hasObservedOutput) {
        uncorroboratedSides.push({ side: sideLabel, field: fieldName, reason: 'no_host_observed_output' });
        return { ok: false, anchor: 'none', bindingTiming: contractTiming };
      }
      const boundContract = asgn?.outputContract ?? null;
      if (fieldName === '$root' && val && typeof val === 'object') {
        let worstAnchor = 'direct_observed';
        let anyAfterRun = false;
        for (const [k, v] of Object.entries(val)) {
          const c = corroborateFieldAgainstObservedRun(runRec, k, v, deliv.projections, boundContract, { contractTiming });
          if (!c.corroborated) {
            uncorroboratedSides.push({ side: sideLabel, field: k, reason: c.mode });
            return { ok: false, anchor: 'none', bindingTiming: contractTiming };
          }
          if (c.projection) {
            projectionsApplied.push({ side: sideLabel, ...c.projection });
            if (c.projection.bindingTiming === 'after_run') anyAfterRun = true;
          }
          if (c.anchor === 'post_hoc') worstAnchor = 'post_hoc';
          else if (c.anchor === 'pre_bound_contract' && worstAnchor === 'direct_observed') worstAnchor = 'pre_bound_contract';
        }
        return { ok: true, anchor: worstAnchor, bindingTiming: anyAfterRun ? 'after_run' : contractTiming };
      }
      const c = corroborateFieldAgainstObservedRun(runRec, fieldName, val, deliv.projections, boundContract, { contractTiming });
      if (!c.corroborated) {
        uncorroboratedSides.push({ side: sideLabel, field: fieldName, reason: c.mode });
        return { ok: false, anchor: 'none', bindingTiming: contractTiming };
      }
      if (c.projection) projectionsApplied.push({ side: sideLabel, ...c.projection });
      return { ok: true, anchor: c.anchor, bindingTiming: c.projection?.bindingTiming ?? contractTiming };
    };

    const evaluatePairAnchors = (fieldName, pInfo, qInfo) => {
      if (!pInfo.ok || !qInfo.ok) return;
      const pAnchored = pInfo.anchor === 'direct_observed' || pInfo.anchor === 'pre_bound_contract';
      const qAnchored = qInfo.anchor === 'direct_observed' || qInfo.anchor === 'pre_bound_contract';
      if (pInfo.bindingTiming === 'after_run' || qInfo.bindingTiming === 'after_run') {
        postHocDisallowedFields.push({ field: fieldName, reason: 'contract_registered_after_run' });
      } else if (!pAnchored && !qAnchored) {
        postHocDisallowedFields.push({ field: fieldName, reason: 'both_sides_post_hoc_projection_without_prebound_contract' });
      } else if (!pAnchored || !qAnchored) {
        postHocDisallowedFields.push({ field: fieldName, reason: 'one_sided_post_hoc_projection', side: !pAnchored ? 'primary' : 'peer' });
      }
    };

    if (Array.isArray(fields) && fields.length > 0) {
      for (const f of fields) {
        const fname = String(f);
        checkedPrimaryFields.push(fname);
        const pRes = extractFieldPath(primary.structuredOutput, fname);
        const qRes = extractFieldPath(peer.structuredOutput, fname);
        const pInfo = pRes.found
          ? checkSideCorroboration(primaryRun, primary, primaryAsgn, fname, pRes.value, 'primary', primaryContractTiming)
          : { ok: false, anchor: 'none', bindingTiming: primaryContractTiming };
        const qInfo = qRes.found
          ? checkSideCorroboration(peerRun, peer, peerAsgn, fname, qRes.value, 'peer', peerContractTiming)
          : { ok: false, anchor: 'none', bindingTiming: peerContractTiming };
        evaluatePairAnchors(fname, pInfo, qInfo);
        const valuesEqual = pRes.found && qRes.found && isDeepStrictEqual(pRes.value, qRes.value);
        comparisons.push({
          field: fname,
          primaryValue: pRes.value,
          peerValue: qRes.value,
          primaryHostCorroborated: pInfo.ok,
          peerHostCorroborated: qInfo.ok,
          primaryAnchor: pInfo.anchor,
          peerAnchor: qInfo.anchor,
          passed: valuesEqual,
        });
      }
    } else if (Array.isArray(assertions) && assertions.length > 0) {
      for (const a of assertions) {
        const pField = a.primaryField ?? a.field ?? null;
        const qField = a.peerField ?? a.field ?? null;
        if (pField) checkedPrimaryFields.push(String(pField));
        const pRes = extractFieldPath(primary.structuredOutput, pField);
        const qRes = extractFieldPath(peer.structuredOutput, qField);
        const pInfo = pRes.found
          ? checkSideCorroboration(primaryRun, primary, primaryAsgn, pField ?? '$root', pRes.value, 'primary', primaryContractTiming)
          : { ok: false, anchor: 'none', bindingTiming: primaryContractTiming };
        const qInfo = qRes.found
          ? checkSideCorroboration(peerRun, peer, peerAsgn, qField ?? '$root', qRes.value, 'peer', peerContractTiming)
          : { ok: false, anchor: 'none', bindingTiming: peerContractTiming };
        evaluatePairAnchors(pField ?? '$root', pInfo, qInfo);
        const op = a.op ?? 'eq';
        let passed = false;
        if (pRes.found && qRes.found) {
          if (op === 'eq') passed = isDeepStrictEqual(pRes.value, qRes.value);
          else if (op === 'neq') passed = !isDeepStrictEqual(pRes.value, qRes.value);
        }
        comparisons.push({
          primaryField: pField,
          peerField: qField,
          op,
          primaryValue: pRes.value,
          peerValue: qRes.value,
          primaryHostCorroborated: pInfo.ok,
          peerHostCorroborated: qInfo.ok,
          primaryAnchor: pInfo.anchor,
          peerAnchor: qInfo.anchor,
          passed,
        });
      }
    } else {
      const allKeys = typeof primary.structuredOutput === 'object' ? Object.keys(primary.structuredOutput) : ['$root'];
      checkedPrimaryFields.push(...allKeys);
      const pInfo = checkSideCorroboration(primaryRun, primary, primaryAsgn, '$root', primary.structuredOutput, 'primary', primaryContractTiming);
      const qInfo = checkSideCorroboration(peerRun, peer, peerAsgn, '$root', peer.structuredOutput, 'peer', peerContractTiming);
      evaluatePairAnchors('$root', pInfo, qInfo);
      const passed = isDeepStrictEqual(primary.structuredOutput, peer.structuredOutput);
      comparisons.push({
        field: '$root',
        primaryValue: primary.structuredOutput,
        peerValue: peer.structuredOutput,
        primaryHostCorroborated: pInfo.ok,
        peerHostCorroborated: qInfo.ok,
        primaryAnchor: pInfo.anchor,
        peerAnchor: qInfo.anchor,
        passed,
      });
    }

    const valuesMatch = comparisons.length > 0 && comparisons.every((c) => c.passed);
    const hasPostHocBlock = postHocDisallowedFields.length > 0;
    const independentEvidence = uncorroboratedSides.length === 0 && inputIdentity === 'same' && !hasPostHocBlock;
    const evidenceKind = independentEvidence
      ? 'host_observed_comparison'
      : uncorroboratedSides.length > 0
        ? 'coordinator_transcription_match'
        : hasPostHocBlock
          ? 'post_hoc_projection_match'
          : 'unverified_input_value_match';
    const passed = valuesMatch && independentEvidence;

    const seq = ++this._verifSeq;
    const verificationId = makeId('cmp');
    const nowIso = new Date().toISOString();

    const allPrimaryFields = typeof primary.structuredOutput === 'object' ? Object.keys(primary.structuredOutput) : [];
    const coveredFields = [...new Set(checkedPrimaryFields)];
    const uncoveredFields = allPrimaryFields.filter((f) => !coveredFields.includes(f));

    primary.fieldVerification = primary.fieldVerification ?? {};
    for (const c of comparisons) {
      const f = c.field ?? c.primaryField;
      if (!f || f === '$root') continue;
      if (!c.passed) {
        primary.fieldVerification[f] = { status: 'conflicting', verificationId, seq, ts: nowIso };
      } else if (c.primaryHostCorroborated && c.peerHostCorroborated) {
        primary.fieldVerification[f] = { status: 'verified', verificationId, seq, ts: nowIso };
      }
    }
    if (!valuesMatch) {
      primary.lastConflictSeq = seq;
      primary.lastConflictVerificationId = verificationId;
    }

    const conflictingFields = this._collectConflictingFields(primary);
    const coverageScope =
      conflictingFields.length > 0
        ? 'partial_with_conflicts'
        : uncoveredFields.length > 0
          ? 'partial'
          : 'full';

    const record = Object.freeze({
      kind: 'comparison',
      seq,
      verificationId,
      planId: primaryAsgn.planId,
      goalVersion: primary.goalVersion,
      taskRevision: primaryAsgn.taskRevision ?? 1,
      inputRef: primary.inputRef,
      reportedValuesEqual: valuesMatch,
      inputIdentity,
      inputIdentityReason,
      ...(inputTransformBasis ? { inputTransformBasis } : {}),
      ...(equivalenceClaim ? { equivalenceClaim } : {}),
      ...(projectionsApplied.length > 0 ? { projectionsApplied } : {}),
      primary: {
        assignmentId: primaryAsgn.assignmentId,
        taskId: primaryAsgn.taskId,
        resultId: primary.resultId,
        contentHash: primary.contentHash,
        producerChildSessionId: primarySession,
        producerRunId: primary.producerRunId,
        outputProvenance: primary.outputProvenance ?? 'coordinator_transcription',
      },
      peer: {
        assignmentId: peerAsgn.assignmentId,
        taskId: peerAsgn.taskId,
        resultId: peer.resultId,
        contentHash: peer.contentHash,
        producerChildSessionId: peerSession,
        producerRunId: peer.producerRunId,
        outputProvenance: peer.outputProvenance ?? 'coordinator_transcription',
      },
      comparisons,
      valuesMatch,
      independentEvidence,
      evidenceKind,
      ...(uncorroboratedSides.length ? { uncorroboratedSides } : {}),
      coveredFields,
      uncoveredFields,
      conflictingFields,
      coverageScope,
      computedFacts: {
        reportedValuesEqual: valuesMatch,
        inputIdentity,
        inputIdentityReason,
        coveredFields,
        uncoveredFields,
        conflictingFields,
      },
      postHocAnalysis: {
        usedPostHocProjection: projectionsApplied.some((p) => p.preBound !== true),
        recomputedValuesMatch: valuesMatch && uncorroboratedSides.length === 0,
        projectionsApplied,
        disallowedFields: postHocDisallowedFields,
      },
      taskAcceptance: {
        eligible: passed,
        reason: passed
          ? 'independent_verification_eligible'
          : uncorroboratedSides.length > 0
            ? 'uncorroborated_output'
            : hasPostHocBlock
              ? postHocDisallowedFields[0].reason
              : inputIdentity !== 'same'
                ? inputIdentityReason
                : 'values_mismatch',
      },
      summaryVerified: false,
      verifiedSummary: formatVerifiedSummary(primary.structuredOutput, coveredFields),
      passed,
      recordedAt: nowIso,
    });
    this.verifications.set(verificationId, record);

    if (!passed) {
      primary.accepted = false;
      if (primaryAsgn.acceptance?.resultId === primary.resultId) {
        primaryAsgn.acceptance = null;
        primaryAsgn.lifecycleState = 'result_received';
      }
    }

    return {
      ok: true,
      verificationId,
      passed,
      valuesMatch,
      reportedValuesEqual: valuesMatch,
      ...(equivalenceClaim ? { equivalenceClaim } : {}),
      independentEvidence,
      evidenceKind,
      inputIdentity,
      inputIdentityReason,
      ...(inputTransformBasis ? { inputTransformBasis } : {}),
      ...(projectionsApplied.length > 0 ? { projectionsApplied } : {}),
      computedFacts: record.computedFacts,
      postHocAnalysis: record.postHocAnalysis,
      taskAcceptance: record.taskAcceptance,
      ...(uncorroboratedSides.length
        ? { code: 'UNCORROBORATED_COORDINATOR_TRANSCRIPTION', uncorroboratedSides }
        : hasPostHocBlock
          ? { code: 'POST_HOC_PROJECTION_NOT_PREBOUND', postHocDisallowedFields }
          : inputIdentity !== 'same'
            ? { code: 'INPUT_IDENTITY_UNVERIFIED' }
            : {}),
      coverageScope,
      coveredFields,
      uncoveredFields,
      conflictingFields,
      summaryVerified: false,
      verifiedSummary: record.verifiedSummary,
      comparison: record,
    };
  }

  /**
   * Bind an observed real host receipt to an assignment.
   * Rejects forged/unknown receipts; idempotent on replay; keeps ambiguous/uncorroborated identity unbound.
   */
  bindAssignment({
    assignmentId,
    receiptRef,
    childSessionId = null,
    runId = null,
    planId = null,
    planRevision = null,
  } = {}) {
    const asgn = this.assignments.get(assignmentId);
    if (!asgn) {
      return failExec('ASSIGNMENT_NOT_FOUND', `Assignment '${assignmentId}' not found.`);
    }

    if (planId != null && planId !== asgn.planId) {
      return failExec('PLAN_MISMATCH', `Assignment '${assignmentId}' belongs to plan '${asgn.planId}', not '${planId}'.`, {
        assignmentId,
        expectedPlanId: asgn.planId,
        requestedPlanId: planId,
      });
    }
    if (planRevision != null && planRevision !== asgn.planRevision) {
      return failExec(
        'PLAN_REVISION_MISMATCH',
        `Assignment '${assignmentId}' is at planRevision ${asgn.planRevision}, not ${planRevision}.`,
        { assignmentId, expectedPlanRevision: asgn.planRevision, requestedPlanRevision: planRevision }
      );
    }

    if (typeof receiptRef !== 'string' || !this.receipts.has(receiptRef)) {
      return failExec(
        'UNVERIFIED_RECEIPT_REF',
        `Receipt '${String(receiptRef)}' was not observed from DSH in this context. Cannot forge execution.`,
        { assignmentId }
      );
    }

    const receipt = this.receipts.get(receiptRef);
    if (receipt.isError) {
      return failExec(
        'RECEIPT_IS_ERROR',
        `Receipt '${receiptRef}' represents a failed tool call and cannot bind as an active execution.`,
        { assignmentId, receiptRef }
      );
    }

    if (!this._isSameParentTree(receipt.parentSessionId)) {
      return failExec(
        'PARENT_SESSION_MISMATCH',
        `Receipt '${receiptRef}' belongs to parentSessionId '${receipt.parentSessionId}', not '${this.parentSessionId}'.`,
        { assignmentId, receiptRef }
      );
    }

    if (receipt.boundAssignmentId && receipt.boundAssignmentId !== assignmentId) {
      return failExec(
        'RECEIPT_ALREADY_BOUND',
        `Receipt '${receiptRef}' is already bound to assignment '${receipt.boundAssignmentId}'.`,
        { assignmentId, receiptRef, boundAssignmentId: receipt.boundAssignmentId }
      );
    }

    this._reconcileReceiptWithRuns(receipt);
    const hostResolvedId = receipt.resolvedChildSessionId ?? null;
    const knownForName = receipt.agentName ? this.nameToSessionIds.get(receipt.agentName) : null;

    if (childSessionId != null) {
      if (typeof childSessionId !== 'string' || !childSessionId.trim()) {
        return failExec('INVALID_CHILD_SESSION', 'childSessionId must be a non-empty string when provided.', {
          assignmentId,
          receiptRef,
        });
      }
      if (!this.childSessionToRuns.has(childSessionId)) {
        return failExec(
          'UNOBSERVED_CHILD_SESSION',
          `Child session '${childSessionId}' has no observed host subagent event in this context.`,
          { assignmentId, receiptRef }
        );
      }
      if (hostResolvedId && childSessionId !== hostResolvedId) {
        return failExec(
          'IDENTITY_MISMATCH',
          `Receipt '${receiptRef}' resolved to '${hostResolvedId}', contradicting caller childSessionId '${childSessionId}'.`,
          { assignmentId, receiptRef, receiptChildSessionId: hostResolvedId, requestedChildSessionId: childSessionId }
        );
      }
      let corroboratedByRun = false;
      for (const rid of this.childSessionToRuns.get(childSessionId)) {
        const runRec = this.runs.get(rid);
        if (!this._isSameParentTree(runRec?.parentSessionId)) {
          return failExec('IDENTITY_MISMATCH', `Child session '${childSessionId}' belongs to a different parent session.`, {
            assignmentId,
            receiptRef,
            requestedChildSessionId: childSessionId,
          });
        }
        if (receipt.agentName && runRec?.agentName) {
          if (runRec.agentName !== receipt.agentName) {
            return failExec(
              'IDENTITY_MISMATCH',
              `Child session '${childSessionId}' belongs to agent '${runRec.agentName}', contradicting receipt agent '${receipt.agentName}'.`,
              { assignmentId, receiptRef, receiptAgentName: receipt.agentName, observedAgentName: runRec.agentName }
            );
          }
          corroboratedByRun = true;
        }
      }
      if (receipt.agentName) {
        if (knownForName && knownForName.size > 0 && !knownForName.has(childSessionId)) {
          return failExec(
            'IDENTITY_MISMATCH',
            `Child session '${childSessionId}' is not associated with receipt agent '${receipt.agentName}'.`,
            { assignmentId, receiptRef, receiptAgentName: receipt.agentName, requestedChildSessionId: childSessionId }
          );
        }
        if (!hostResolvedId && !knownForName?.has(childSessionId) && !corroboratedByRun) {
          return failExec(
            'IDENTITY_UNRESOLVED',
            `Cannot corroborate caller childSessionId '${childSessionId}' against receipt agent '${receipt.agentName}' without host identity link.`,
            { assignmentId, receiptRef, receiptAgentName: receipt.agentName, requestedChildSessionId: childSessionId }
          );
        }
      }
    }

    let validatedRunId = null;
    if (runId != null) {
      const runRec = this.runs.get(runId);
      if (!runRec) {
        return failExec('UNOBSERVED_RUN_ID', `Run '${runId}' was not observed in this context.`, {
          assignmentId,
          receiptRef,
          requestedRunId: runId,
        });
      }
      if (!this._isSameParentTree(runRec.parentSessionId)) {
        return failExec(
          'IDENTITY_MISMATCH',
          `Run '${runId}' belongs to parentSessionId '${runRec.parentSessionId}', not '${this.parentSessionId}'.`,
          { assignmentId, receiptRef, requestedRunId: runId }
        );
      }
      const expectedSession = hostResolvedId ?? childSessionId;
      if (expectedSession && runRec.childSessionId && runRec.childSessionId !== expectedSession) {
        return failExec(
          'IDENTITY_MISMATCH',
          `Run '${runId}' belongs to child session '${runRec.childSessionId}', not '${expectedSession}'.`,
          { assignmentId, receiptRef, requestedRunId: runId, expectedChildSessionId: expectedSession, observedChildSessionId: runRec.childSessionId }
        );
      }
      if (receipt.agentName) {
        if (runRec.agentName && runRec.agentName !== receipt.agentName) {
          return failExec(
            'IDENTITY_MISMATCH',
            `Run '${runId}' belongs to agent '${runRec.agentName}', contradicting receipt agent '${receipt.agentName}'.`,
            { assignmentId, receiptRef, requestedRunId: runId, receiptAgentName: receipt.agentName, observedAgentName: runRec.agentName }
          );
        }
        if (knownForName && knownForName.size > 0 && runRec.childSessionId && !knownForName.has(runRec.childSessionId)) {
          return failExec(
            'IDENTITY_MISMATCH',
            `Run '${runId}' child session '${runRec.childSessionId}' is not associated with receipt agent '${receipt.agentName}'.`,
            { assignmentId, receiptRef, requestedRunId: runId, receiptAgentName: receipt.agentName }
          );
        }
        if (!hostResolvedId && !knownForName?.has(runRec.childSessionId) && runRec.agentName !== receipt.agentName) {
          return failExec(
            'IDENTITY_UNRESOLVED',
            `Cannot corroborate caller runId '${runId}' against receipt agent '${receipt.agentName}' without host identity link.`,
            { assignmentId, receiptRef, requestedRunId: runId, receiptAgentName: receipt.agentName }
          );
        }
      }
      validatedRunId = runId;
    }

    const resolvedId = hostResolvedId ?? childSessionId ?? (validatedRunId ? this.runs.get(validatedRunId)?.childSessionId ?? null : null);

    if (resolvedId && asgn.childSessionId && resolvedId !== asgn.childSessionId) {
      return failExec(
        'CHILD_SESSION_CONFLICT',
        `Assignment '${assignmentId}' is already bound to session '${asgn.childSessionId}', cannot rebind to '${resolvedId}'.`,
        { assignmentId, receiptRef, existingChildSessionId: asgn.childSessionId, requestedChildSessionId: resolvedId }
      );
    }

    if (asgn.boundReceiptRefs.includes(receiptRef)) {
      return {
        ok: true,
        idempotentReplay: true,
        assignmentId,
        receiptRef,
        planId: asgn.planId,
        taskId: asgn.taskId,
        roleId: asgn.roleId,
        lifecycleState: asgn.lifecycleState,
        identityResolved: Boolean(asgn.childSessionId),
        childSessionId: asgn.childSessionId,
        agentName: asgn.agentName,
        runIds: [...asgn.runIds],
        executed: asgn.runIds.length > 0,
        agentsStarted: asgn.childSessionId ? 1 : 0,
      };
    }

    // --- All validations passed: commit mutations atomically ---
    receipt.boundAssignmentId = assignmentId;
    asgn.boundReceiptRefs.push(receiptRef);
    if (receipt.agentName && !asgn.agentName) asgn.agentName = receipt.agentName;

    if (receipt.kind === 'activation' && asgn.lifecycleState === 'planned') {
      asgn.lifecycleState = 'activation_acknowledged';
    }

    if (resolvedId) {
      asgn.childSessionId = resolvedId;
      const runIds = validatedRunId ? [validatedRunId] : [...(this.childSessionToRuns.get(resolvedId) ?? [])];
      for (const rid of runIds) {
        if (!asgn.runIds.includes(rid)) asgn.runIds.push(rid);
        this._advanceLifecycleFromRun(asgn, this.runs.get(rid));
      }
    }

    return {
      ok: true,
      idempotentReplay: false,
      assignmentId,
      receiptRef,
      planId: asgn.planId,
      taskId: asgn.taskId,
      roleId: asgn.roleId,
      lifecycleState: asgn.lifecycleState,
      identityResolved: Boolean(asgn.childSessionId),
      childSessionId: asgn.childSessionId,
      agentName: asgn.agentName,
      runIds: [...asgn.runIds],
      executed: asgn.runIds.length > 0,
      agentsStarted: asgn.childSessionId ? 1 : 0,
    };
  }

  /**
   * Record a deliverable received from a participant.
   * If `goalVersion` is older than the plan's current `goal.version`, routes to `staleResults`
   * without overwriting current deliverables.
   * Without real observed execution evidence, records as `draft_only` / `self_report` (never auto-verified).
   */
  recordResultDelivery({
    assignmentId,
    goalVersion = null,
    planRevision = null,
    summary = '',
    structuredOutput = null,
    projections = null,
    inputRef = null,
    inputMaterial = null,
    inputTransform = null,
    artifactRef = null,
    currentPlanGoalVersion = null,
    currentPlanRevision = null,
    planStatus = null,
    plan = null,
    producerChildSessionId = null,
    producerRunId = null,
    evidenceSource = null,
    verificationRef = null,
  } = {}) {
    const asgn = this.assignments.get(assignmentId);
    if (!asgn) return fail('ASSIGNMENT_NOT_FOUND', `Assignment '${assignmentId}' not found.`);
    if (planStatus === 'closed') {
      return fail('PLAN_CLOSED', `Plan '${asgn.planId}' is closed; cannot record new deliverables.`, { assignmentId });
    }

    const resultGoalVersion = goalVersion ?? asgn.goalVersion;
    const activeGoalVersion = currentPlanGoalVersion ?? asgn.goalVersion;
    const activePlanRevision = currentPlanRevision ?? asgn.planRevision;
    const resultPlanRevision = planRevision ?? activePlanRevision;

    if (!Number.isInteger(resultGoalVersion) || resultGoalVersion < 1) {
      return fail('INVALID_GOAL_VERSION', 'goalVersion must be a positive integer.', { assignmentId });
    }
    if (resultGoalVersion > activeGoalVersion) {
      return fail(
        'FUTURE_GOAL_VERSION',
        `Result goalVersion (${resultGoalVersion}) exceeds active goalVersion (${activeGoalVersion}).`,
        { assignmentId, resultGoalVersion, activeGoalVersion }
      );
    }

    let observedProducerRun = asgn.runIds.at(-1) ?? null;
    if (producerRunId != null) {
      const runRec = typeof producerRunId === 'string' ? this.runs.get(producerRunId) : null;
      if (
        !runRec ||
        !this._isSameParentTree(runRec.parentSessionId) ||
        (asgn.childSessionId && runRec.childSessionId && runRec.childSessionId !== asgn.childSessionId)
      ) {
        return fail(
          'INVALID_PRODUCER_RUN',
          `producerRunId '${String(producerRunId)}' is not an observed run for assignment '${assignmentId}'.`,
          { assignmentId, producerRunId }
        );
      }
      observedProducerRun = producerRunId;
    }

    const hasExternalEvidence = Boolean(observedProducerRun || asgn.boundReceiptRefs.length > 0);
    // Delivery itself can only be self_check (backed by observed execution) or self_report;
    // independent_verification requires a bound Path A attestation or Path B comparison on this deliverable.
    const normalizedSource =
      evidenceSource === 'self_report'
        ? 'self_report'
        : hasExternalEvidence
          ? 'self_check'
          : 'self_report';
    const trimmedSummary = String(summary).slice(0, 500);
    const clonedStructured = structuredOutput !== null && structuredOutput !== undefined ? structuredClone(structuredOutput) : null;
    const normalizedInputRef = typeof inputRef === 'string' && inputRef.trim() ? inputRef.trim() : null;
    const matInfo = computeMaterialHash(inputMaterial);
    const normalizedInputTransform =
      inputTransform && typeof inputTransform === 'object' && typeof inputTransform.fromHash === 'string' && typeof inputTransform.basis === 'string' && inputTransform.basis.trim()
        ? {
            fromHash: inputTransform.fromHash.trim(),
            basis: inputTransform.basis.trim(),
            op: typeof inputTransform.op === 'string' && inputTransform.op.trim() ? inputTransform.op.trim() : null,
          }
        : matInfo?.transform ?? null;
    const producerRunRec = observedProducerRun ? this.runs.get(observedProducerRun) : null;
    const declaredBeforeRun = this._bindingTiming(asgn, producerRunRec, asgn.createdSeq) === 'before_run';
    const priorMaterial = declaredBeforeRun ? asgn.boundMaterial : null;
    let inputDeliveredVerified = 'unknown';
    let inputBindingReason = null;
    if (matInfo?.empty) {
      inputDeliveredVerified = false;
      inputBindingReason = 'empty_input_material';
    } else if (matInfo?.hashOnly) {
      if (this._registeredMaterials.has(matInfo.materialHash)) {
        const regRaw = this._registeredMaterials.get(matInfo.materialHash);
        const texts = asgn.boundReceiptRefs.map((ref) => this._dispatchTexts.get(ref)).filter((t) => typeof t === 'string');
        if (typeof regRaw === 'string' && texts.length > 0) {
          const covs = texts.map((t) => verifyMaterialCoverageInDispatch(t, regRaw, { boundMaterial: priorMaterial }));
          if (covs.some((c) => c.status === 'complete')) {
            inputDeliveredVerified = true;
            inputBindingReason = 'verified_host_registered_material';
          } else if (covs.some((c) => c.status === 'partial')) {
            inputDeliveredVerified = 'partial';
            inputBindingReason = 'partial_material_fragment_only';
          } else {
            inputDeliveredVerified = false;
            inputBindingReason = 'material_not_in_dispatched_prompt';
          }
        } else {
          inputDeliveredVerified = 'unknown';
          inputBindingReason = 'unverified_caller_hash_without_host_delivery';
        }
      } else {
        inputDeliveredVerified = 'unknown';
        inputBindingReason = 'unverified_caller_hash_without_host_delivery';
      }
    } else if (matInfo?.rawContent != null && asgn.boundReceiptRefs.length > 0) {
      const texts = asgn.boundReceiptRefs.map((ref) => this._dispatchTexts.get(ref)).filter((t) => typeof t === 'string');
      if (texts.length > 0) {
        const covs = texts.map((t) =>
          verifyMaterialCoverageInDispatch(t, matInfo.rawContent, { boundMaterial: priorMaterial })
        );
        const completeCov = covs.find((c) => c.status === 'complete');
        const authPartialCov = covs.find((c) => c.status === 'partial_authorized');
        const partialCov = covs.find((c) => c.status === 'partial');
        if (completeCov) {
          inputDeliveredVerified = true;
          inputBindingReason = completeCov.reason;
          this._registeredMaterials.set(matInfo.materialHash, matInfo.rawContent);
          if (this._registeredMaterials.size > MAX_OBSERVED_RECEIPTS) {
            const oldest = this._registeredMaterials.keys().next().value;
            if (oldest !== undefined) this._registeredMaterials.delete(oldest);
          }
        } else if (authPartialCov) {
          inputDeliveredVerified = 'partial_authorized';
          inputBindingReason = authPartialCov.reason;
        } else if (partialCov) {
          inputDeliveredVerified = 'partial';
          inputBindingReason = partialCov.reason;
        } else {
          inputDeliveredVerified = false;
          inputBindingReason = 'material_not_in_dispatched_prompt';
        }
      }
    }
    const contentHash = computeDeliverableHash({
      goalVersion: resultGoalVersion,
      summary: trimmedSummary,
      structuredOutput: clonedStructured,
      artifactRef,
      inputRef: normalizedInputRef,
    });

    const corroboratedFields = [];
    const uncorroboratedFields = [];
    let outputProvenance = 'coordinator_transcription';
    let hostCorroborated = false;
    if (producerRunRec?.hasObservedOutput && clonedStructured && typeof clonedStructured === 'object') {
      let anyProjection = false;
      let anyPostHoc = false;
      const contractTiming = this._getContractTimingForRun(asgn, producerRunRec);
      for (const [k, v] of Object.entries(clonedStructured)) {
        const c = corroborateFieldAgainstObservedRun(producerRunRec, k, v, projections, asgn.outputContract ?? null, {
          contractTiming,
        });
        if (c.corroborated) {
          corroboratedFields.push(k);
          if (c.mode === 'host_observed_projection') anyProjection = true;
          if (c.mode === 'post_hoc_projection') anyPostHoc = true;
        } else {
          uncorroboratedFields.push(k);
        }
      }
      if (corroboratedFields.length > 0 && uncorroboratedFields.length === 0) {
        hostCorroborated = true;
        outputProvenance = (anyProjection || anyPostHoc) ? 'host_observed_projection' : 'host_observed';
      }
    }

    const entry = {
      resultId: makeId('res'),
      ts: new Date().toISOString(),
      goalVersion: resultGoalVersion,
      planRevision: resultPlanRevision,
      taskRevision: asgn.taskRevision ?? 1,
      summary: trimmedSummary,
      summaryVerified: false,
      structuredOutput: clonedStructured,
      projections: projections ? structuredClone(projections) : null,
      inputRef: normalizedInputRef,
      inputMaterialHash: matInfo?.materialHash ?? null,
      inputMaterialVersion: matInfo?.version ?? null,
      inputMaterialId: matInfo?.materialId ?? null,
      inputDeliveredVerified,
      inputBindingReason,
      inputTransform: normalizedInputTransform,
      artifactRef,
      contentHash,
      producerChildSessionId: producerChildSessionId ?? asgn.childSessionId ?? null,
      producerRunId: observedProducerRun,
      outputProvenance,
      hostCorroborated,
      corroboratedFields,
      uncorroboratedFields,
      fieldVerification: {},
      lastConflictSeq: 0,
      lastConflictVerificationId: null,
      evidenceSource: normalizedSource,
      verificationRef: null,
      hasExternalEvidence,
      status: hasExternalEvidence ? 'pending_review' : 'draft_only',
      accepted: false,
    };

    if (resultGoalVersion < activeGoalVersion) {
      asgn.staleResults.push({ ...entry, status: 'stale', reason: 'stale_goal_version' });
      return {
        ok: true,
        stale: true,
        routedToHistory: true,
        assignmentId,
        resultGoalVersion,
        activeGoalVersion,
        entry,
      };
    }

    asgn.deliverables.push(entry);
    asgn.goalVersion = activeGoalVersion;
    asgn.planRevision = activePlanRevision;
    asgn.acceptance = null;
    asgn.lifecycleState = 'result_received';
    return { ok: true, stale: false, assignmentId, lifecycleState: asgn.lifecycleState, entry };
  }

  /**
   * Mark a SINGLE specific deliverable (`resultId`) accepted with explicit `passed: true`,
   * active goalVersion/planRevision check, and real observed provenance verification.
   * Never batch-approves conflicting deliverables.
   */
  acceptDeliverable({
    assignmentId,
    resultId = null,
    taskId = null,
    verifiedBy = null,
    checkSummary = '',
    passed,
    goalVersion = null,
    planRevision = null,
    currentPlanGoalVersion = null,
    currentPlanRevision = null,
    planStatus = null,
    plan = null,
    requiredFields = null,
    verificationType = null,
    verificationRef = null,
    artifactFreshnessCheck = null,
  } = {}) {
    const asgn = this.assignments.get(assignmentId);
    if (!asgn) return fail('ASSIGNMENT_NOT_FOUND', `Assignment '${assignmentId}' not found.`);
    if (planStatus === 'closed') {
      return fail('PLAN_CLOSED', `Plan '${asgn.planId}' is closed; cannot accept deliverables.`, { assignmentId });
    }
    if (typeof artifactFreshnessCheck === 'function') {
      const freshness = artifactFreshnessCheck(resultId);
      if (freshness && freshness.fresh === false) {
        return fail(
          freshness.code ?? 'GIH_STALE_ARTIFACT',
          `Artifact '${resultId}' was modified after verification; re-verification is required.`,
          { assignmentId, resultId, mutatedTargets: freshness.mutatedTargets ?? [] }
        );
      }
    }
    if (passed !== true) {
      return fail('ACCEPTANCE_REQUIRES_EXPLICIT_PASS', 'Acceptance requires explicit passed: true.', { assignmentId });
    }
    if (!checkSummary || !String(checkSummary).trim()) {
      return fail('ACCEPTANCE_REQUIRES_CHECK', 'Acceptance requires a non-empty checkSummary.', { assignmentId });
    }
    if (typeof resultId !== 'string' || !resultId.trim()) {
      return fail(
        'RESULT_ID_REQUIRED',
        'Acceptance must specify a unique resultId; batch approval of deliverables is not allowed.',
        { assignmentId }
      );
    }
    if (taskId != null && taskId !== asgn.taskId) {
      return fail('TASK_MISMATCH', `Assignment '${assignmentId}' is for task '${asgn.taskId}', not '${taskId}'.`, {
        assignmentId,
        expectedTaskId: asgn.taskId,
        requestedTaskId: taskId,
      });
    }
    if (verificationType != null && !EVIDENCE_SOURCES.includes(verificationType)) {
      return fail(
        'INVALID_VERIFICATION_TYPE',
        `Invalid verificationType '${String(verificationType)}'. Expected one of: ${EVIDENCE_SOURCES.join(', ')}.`,
        { assignmentId, resultId }
      );
    }

    const target = asgn.deliverables.find((d) => d.resultId === resultId);
    if (!target) {
      return fail('DELIVERABLE_NOT_FOUND', `Deliverable '${resultId}' not found on assignment '${assignmentId}'.`, {
        assignmentId,
        resultId,
      });
    }

    const activeGoalVersion = currentPlanGoalVersion ?? asgn.goalVersion;
    const activePlanRevision = currentPlanRevision ?? asgn.planRevision;

    if (goalVersion != null && goalVersion !== target.goalVersion) {
      return fail(
        'GOAL_VERSION_MISMATCH',
        `Deliverable '${resultId}' has goalVersion ${target.goalVersion}, not ${goalVersion}.`,
        { assignmentId, resultId, expectedGoalVersion: target.goalVersion, requestedGoalVersion: goalVersion }
      );
    }
    if (target.goalVersion < activeGoalVersion) {
      return fail(
        'STALE_GOAL_VERSION',
        `Deliverable '${resultId}' belongs to stale goalVersion ${target.goalVersion}; active goalVersion is ${activeGoalVersion}.`,
        { assignmentId, resultId, resultGoalVersion: target.goalVersion, activeGoalVersion }
      );
    }
    if (planRevision != null && planRevision !== activePlanRevision) {
      return fail(
        'PLAN_REVISION_MISMATCH',
        `Plan revision mismatch: active is ${activePlanRevision}, requested ${planRevision}.`,
        { assignmentId, resultId, expectedPlanRevision: activePlanRevision, requestedPlanRevision: planRevision }
      );
    }
    const taskCheck = this._checkLiveTaskValidity(plan, asgn);
    if (!taskCheck.ok) {
      return fail(taskCheck.code, taskCheck.error, { assignmentId, resultId });
    }

    if (target.accepted) {
      return fail('ALREADY_ACCEPTED', `Deliverable '${resultId}' was already accepted.`, { assignmentId, resultId });
    }

    const effectiveVerifRef = verificationRef ?? target.verificationRef ?? null;
    const boundCheck = effectiveVerifRef
      ? this._validateBoundVerification({ asgn, target, verificationRef: effectiveVerifRef, activeGoalVersion, plan, requiredFields })
      : null;

    const effectiveVerifType = verificationType
      ? verificationType
      : boundCheck?.ok && target.hasExternalEvidence
        ? 'independent_verification'
        : target.hasExternalEvidence
          ? 'self_check'
          : 'self_report';

    let verifiedRecord = null;
    if (effectiveVerifType === 'independent_verification') {
      if (!target.hasExternalEvidence) {
        return fail(
          'MISSING_VERIFICATION_EVIDENCE',
          'independent_verification requires observed producer execution evidence on the deliverable.',
          { assignmentId, resultId }
        );
      }
      const check = boundCheck ?? this._validateBoundVerification({ asgn, target, verificationRef: effectiveVerifRef, activeGoalVersion, plan, requiredFields });
      if (!check.ok) {
        return fail(check.code, check.error, {
          assignmentId,
          resultId,
          ...(check.coveredFields ? { coveredFields: check.coveredFields } : {}),
          ...(check.uncoveredFields ? { uncoveredFields: check.uncoveredFields } : {}),
          ...(check.conflictingFields ? { conflictingFields: check.conflictingFields } : {}),
        });
      }
      verifiedRecord = check.verif;
    }

    const supersedesResultIds = [];
    for (const d of asgn.deliverables) {
      if (d.resultId === target.resultId) continue;
      if (d.accepted && d.goalVersion === target.goalVersion) {
        d.accepted = false;
        d.status = 'superseded';
        d.supersededBy = target.resultId;
        supersedesResultIds.push(d.resultId);
      }
    }

    target.accepted = true;
    target.status = 'accepted';
    asgn.acceptedGoalVersion = target.goalVersion;
    const coveredFields = verifiedRecord?.coveredFields ?? [];
    const acceptanceRecord = {
      resultId: target.resultId,
      contentHash: target.contentHash,
      taskId: asgn.taskId,
      taskRevision: asgn.taskRevision ?? 1,
      roleId: asgn.roleId,
      verifiedBy: verifiedBy ?? 'coordinator_check',
      verificationType: effectiveVerifType,
      evidenceKind: verifiedRecord?.evidenceKind ?? effectiveVerifType,
      verificationRef: effectiveVerifRef,
      verificationSeq: verifiedRecord?.seq ?? null,
      coverage: {
        scope: verifiedRecord?.coverageScope ?? (effectiveVerifType === 'independent_verification' ? 'full' : 'self_check'),
        coveredFields,
        uncoveredFields: verifiedRecord?.uncoveredFields ?? [],
        conflictingFields: this._collectConflictingFields(target),
      },
      summaryVerified: false,
      verifiedSummary: verifiedRecord?.verifiedSummary ?? formatVerifiedSummary(target.structuredOutput, coveredFields),
      checkSummary: String(checkSummary).trim(),
      goalVersion: target.goalVersion,
      planRevision: activePlanRevision,
      supersedesResultIds,
      acceptedAt: new Date().toISOString(),
    };
    asgn.acceptance = acceptanceRecord;
    asgn.acceptanceHistory.push(acceptanceRecord);
    asgn.lifecycleState = 'accepted';
    return { ok: true, assignmentId, resultId: target.resultId, lifecycleState: 'accepted', acceptance: acceptanceRecord };
  }

  getInFlightRunsForPlan(planId) {
    const out = [];
    for (const asgn of this.assignments.values()) {
      if (asgn.planId !== planId) continue;
      for (const rid of asgn.runIds) {
        const r = this.runs.get(rid);
        if (r && r.state !== 'ended') {
          out.push({ runId: r.runId, childSessionId: r.childSessionId, taskId: asgn.taskId, roleId: asgn.roleId, state: r.state });
        }
      }
    }
    return out;
  }

  getUnverifiedResultsForPlan(planId) {
    const out = [];
    for (const asgn of this.assignments.values()) {
      if (asgn.planId !== planId) continue;
      for (const d of asgn.deliverables) {
        if (!d.accepted && d.status !== 'superseded') {
          out.push({
            assignmentId: asgn.assignmentId,
            taskId: asgn.taskId,
            roleId: asgn.roleId,
            resultId: d.resultId,
            goalVersion: d.goalVersion,
            status: d.status,
            evidenceSource: d.evidenceSource,
          });
        }
      }
    }
    return out;
  }

  /**
   * Build the structured `org_status` view for a plan: separates planned roles,
   * bound host identities, actual unique participants vs run counts, deliverables,
   * acceptance, dissents, and degradation/independence observations.
   */
  getStatusForPlan(planRecord, { hostCapabilities = null } = {}) {
    const plan = planRecord.plan;
    const planAssignments = [...this.assignments.values()].filter((a) => a.planId === plan.planId);

    const uniqueParticipantIds = new Set();
    const uniqueRunIds = new Set();
    const roleToSessions = new Map();

    for (const a of planAssignments) {
      if (a.childSessionId) {
        uniqueParticipantIds.add(a.childSessionId);
        if (!roleToSessions.has(a.roleId)) roleToSessions.set(a.roleId, new Set());
        roleToSessions.get(a.roleId).add(a.childSessionId);
      }
      for (const rid of a.runIds) uniqueRunIds.add(rid);
    }

    const sessionToRoles = new Map();
    for (const [roleId, sessions] of roleToSessions.entries()) {
      for (const sid of sessions) {
        if (!sessionToRoles.has(sid)) sessionToRoles.set(sid, new Set());
        sessionToRoles.get(sid).add(roleId);
      }
    }
    const sharedIdentityRoles = [...sessionToRoles.entries()]
      .filter(([sessionId, roles]) => roles.size > 1 || (this.parentSessionId && sessionId === this.parentSessionId))
      .map(([sessionId, roles]) => ({ sessionId, roles: [...roles] }));

    let observedIndependence = plan.independence?.observed ?? 'unknown';
    if (sharedIdentityRoles.length > 0) {
      observedIndependence = 'shared_identity_self_check';
    } else if (uniqueParticipantIds.size >= 2) {
      observedIndependence = 'distinct_sessions_context_isolation_unknown';
    } else if (uniqueParticipantIds.size === 0 && plan.roles.length === 1 && plan.roles[0].binding === 'self') {
      observedIndependence = 'single_agent_self_check';
    }

    return {
      ok: true,
      planId: plan.planId,
      revision: plan.revision,
      state: planRecord.state,
      goal: plan.goal,
      plannedRoles: plan.roles,
      relations: plan.relations,
      tasks: plan.tasks,
      uniqueParticipants: uniqueParticipantIds.size,
      totalRuns: uniqueRunIds.size,
      agentsStarted: uniqueParticipantIds.size,
      independence: {
        requested: plan.independence?.requested ?? 'none',
        observed: observedIndependence,
        sharedIdentityRoles,
      },
      assignments: planAssignments.map((a) => {
        const taskCheck = this._checkLiveTaskValidity(plan, a);
        const accTarget = a.acceptance ? a.deliverables.find((d) => d.resultId === a.acceptance.resultId) : null;
        let invalidationReason = null;
        let acceptedValid = false;
        if (a.acceptance) {
          if (!taskCheck.ok) {
            invalidationReason = taskCheck.code;
          } else if (a.acceptance.goalVersion < plan.goal.version) {
            invalidationReason = 'STALE_GOAL_VERSION';
          } else if (accTarget && (accTarget.lastConflictSeq ?? 0) > (a.acceptance.verificationSeq ?? 0)) {
            invalidationReason = 'VERIFICATION_SUPERSEDED_BY_CONFLICT';
          } else if (accTarget && this._collectConflictingFields(accTarget).length > 0) {
            invalidationReason = 'UNRESOLVED_FIELD_CONFLICT';
          } else {
            acceptedValid = true;
          }
        }
        const latestDeliverable = a.deliverables.at(-1) ?? null;
        const verificationValidity = latestDeliverable
          ? this.getValidVerificationForDeliverable({
              assignmentId: a.assignmentId,
              resultId: latestDeliverable.resultId,
              plan,
            })
          : null;
        return {
          assignmentId: a.assignmentId,
          taskId: a.taskId,
          taskRevision: a.taskRevision ?? 1,
          taskActive: taskCheck.ok,
          roleId: a.roleId,
          goalVersion: a.goalVersion,
          lifecycleState: a.lifecycleState,
          agentName: a.agentName,
          childSessionId: a.childSessionId,
          runCount: a.runIds.length,
          deliverableCount: a.deliverables.length,
          staleResultCount: a.staleResults.length,
          accepted: acceptedValid,
          ...(verificationValidity ? { verificationValidity } : {}),
          ...(invalidationReason ? { invalidationReason } : {}),
          acceptanceDetail: a.acceptance
            ? {
                resultId: a.acceptance.resultId,
                verificationType: a.acceptance.verificationType,
                evidenceKind: a.acceptance.evidenceKind ?? a.acceptance.verificationType,
                summaryVerified: Boolean(a.acceptance.summaryVerified),
                verifiedSummary: a.acceptance.verifiedSummary ?? '',
                coverage: a.acceptance.coverage ?? null,
                valid: acceptedValid,
                ...(invalidationReason ? { invalidationReason } : {}),
              }
            : null,
          unenforceableConstraints: a.unenforceableConstraints,
        };
      }),
      messageDeliveries: [...this.messageDeliveries],
      unmatchedReceipts: [...this.receipts.values()]
        .filter((r) => !r.boundAssignmentId)
        .map((r) => ({
          receiptRef: r.receiptRef,
          toolName: r.toolName,
          agentName: r.agentName,
          resolvedChildSessionId: r.resolvedChildSessionId,
          correlatedRunIds: [...r.correlatedRunIds],
          ts: r.ts,
        })),
      dissents: plan.dissents,
      interruptRequests: [...this.interruptRequests.values()],
      degradations: hostCapabilities?.degradations ?? [],
    };
  }

  dispose() {
    this.assignments.clear();
    this.receipts.clear();
    this.runs.clear();
    this.childSessionToRuns.clear();
    this.nameToSessionIds.clear();
    this.interruptRequests.clear();
    this.verifications.clear();
    this.messageDeliveries = [];
    this.peerMessages.clear();
    this.activeRunBySession.clear();
    this._dispatchTexts.clear();
    this._runDeclaredReviewId.clear();
    this._registeredMaterials.clear();
  }

  clearPlanDispatchTexts(planId) {
    if (!planId) return 0;
    let cleared = 0;
    for (const asgn of this.assignments.values()) {
      if (asgn.planId !== planId) continue;
      for (const ref of asgn.boundReceiptRefs) {
        if (this._dispatchTexts.delete(ref)) cleared += 1;
      }
      for (const d of asgn.deliverables) {
        if (d.inputMaterialHash) this._registeredMaterials.delete(d.inputMaterialHash);
      }
    }
    return cleared;
  }
}

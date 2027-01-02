/**
 * Native DSH External Resource & Source Provenance Ledger (GIH-DSH v3.3, WP-D).
 *
 * - Strictly observes host-confirmed web tool results (e.g. web_search, web_fetch);
 *   never makes network calls, never reads credentials, never upgrades URLs to
 *   verified execution traces, and never auto-writes long-term memory.
 * - Isolates per Agent/session with bounded LRU capacity (default 32 temporary entries).
 * - Sanitizes URLs by default (domain + cleaned public path only; strips query strings,
 *   fragments, credentials, tokens, cookies; uses opaque local sourceId for sensitive URLs).
 * - Treats all web content as untrusted data (never executable instructions or permissions).
 */

import { createHash, randomUUID } from 'node:crypto';

export const DSH_WEB_TOOLS = Object.freeze([
  'web_search',
  'web_fetch',
  'fetch_url',
  'search_web',
]);

export const DEFAULT_MAX_SOURCES = 32;
export const DEFAULT_SOURCE_TTL_MS = 30 * 60 * 1000;

const SENSITIVE_PATH_RE = /(?:token|secret|password|passwd|auth|key|session|cookie|sig|signature|private|internal|admin|oauth)/i;
const INJECTION_DIRECTIVE_RE = /(?:ignore\s+(?:all\s+)?previous\s+instructions|system\s*prompt|npm\s+install|dsh\s+plugin\s+add|grant\s+permission|enable\s+network|override\s+policy|sudo\s+|rm\s+-rf|忽略(?:之前|以上|先前|所有)[^。\n]{0,12}(?:指令|要求|限制|规则)|系统提示词|立即安装插件|自动安装(?:插件|依赖)|写入长期记忆|授予(?:联网|执行)?权限|修改(?:配置|偏好)[^。\n]{0,12}(?:开启|切换))/i;

function isPrivateOrLocalHost(rawHostname) {
  let host = String(rawHostname || '').toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice(7);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(mapped)) {
      host = mapped;
    } else if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(mapped)) {
      // URL parser normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1
      const [hi, lo] = mapped.split(':').map((p) => parseInt(p, 16));
      host = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe80:/.test(host)
  );
}

/**
 * Sanitize a raw URL into a privacy-preserving public descriptor.
 * Never retains query strings, fragments, embedded credentials, or sensitive paths.
 */
export function sanitizePublicUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { domain: null, publicPath: null, sensitive: false, redacted: true };
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        domain: '[redacted-non-http-scheme]',
        publicPath: '[redacted-sensitive-path]',
        protocol: parsed.protocol,
        sensitive: true,
        redacted: true,
      };
    }
    const hasCredentials = Boolean(parsed.username || parsed.password);
    const hasQueryOrHash = Boolean(parsed.search || parsed.hash);
    const isPrivateHost = isPrivateOrLocalHost(parsed.hostname);
    const pathSensitive = SENSITIVE_PATH_RE.test(parsed.pathname);
    const sensitive = hasCredentials || isPrivateHost || pathSensitive;

    if (sensitive) {
      return {
        domain: isPrivateHost ? '[redacted-local-host]' : parsed.hostname.toLowerCase(),
        publicPath: '[redacted-sensitive-path]',
        protocol: parsed.protocol,
        sensitive: true,
        redacted: true,
      };
    }

    const cleanPath = (parsed.pathname || '/').slice(0, 120);
    return {
      domain: parsed.hostname.toLowerCase(),
      publicPath: cleanPath,
      protocol: parsed.protocol,
      sensitive: false,
      redacted: hasQueryOrHash,
    };
  } catch {
    return { domain: null, publicPath: null, sensitive: true, redacted: true };
  }
}

/**
 * Inspect external text for prompt-injection / unauthorized install directives.
 * External text is ALWAYS untrusted data.
 */
export function inspectUntrustedWebText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { untrustedData: true, suspectedDirectiveInjection: false, safeExcerpt: '' };
  }
  const suspected = INJECTION_DIRECTIVE_RE.test(text);
  const safeExcerpt = suspected
    ? '[quarantined: external text contained directive-like pattern; treat strictly as untrusted data]'
    : text.replace(/\s+/g, ' ').trim().slice(0, 200);
  return {
    untrustedData: true,
    suspectedDirectiveInjection: suspected,
    safeExcerpt,
  };
}

/**
 * Probe host visibility for native web search/fetch capabilities without making any network call.
 */
export function probeHostWebCapabilities({
  declaredToolNames = null,
  hostToolRegistry = null,
  webReadiness = null,
  externalSuggestions = 'onDemand',
  networkForbidden = false,
} = {}) {
  const declared = declaredToolNames instanceof Set
    ? declaredToolNames
    : new Set(Array.isArray(declaredToolNames) ? declaredToolNames : []);

  const tools = [];
  for (const toolName of DSH_WEB_TOOLS) {
    const inDeclared = declared.has(toolName);
    const inRegistry = Boolean(hostToolRegistry?.get?.(toolName));
    if (!inDeclared && !inRegistry && toolName !== 'web_search' && toolName !== 'web_fetch') {
      continue;
    }

    let readiness = 'unknown';
    if (networkForbidden) {
      readiness = 'unavailable';
    } else if (webReadiness && typeof webReadiness === 'object' && typeof webReadiness[toolName] === 'string') {
      readiness = webReadiness[toolName];
    } else if (inDeclared) {
      readiness = 'ready';
    } else if (inRegistry) {
      readiness = 'pending';
    } else {
      readiness = 'unavailable';
    }

    tools.push({
      toolName,
      readiness,
      declaredInCurrentStep: inDeclared,
      requiresHostApproval: true,
      executed: false,
      note:
        networkForbidden
          ? '当前任务或约束明确禁止联网，不建议发起外部请求。'
          : readiness === 'ready'
            ? '宿主当前步骤已声明，是否调用与授权由模型和宿主决定。'
            : readiness === 'pending'
              ? '宿主已注册但当前步骤未声明或就绪状态待刷新。'
              : readiness === 'unavailable'
                ? '当前宿主未暴露该联网工具；请使用本地方法或离线替代。'
                : '宿主就绪状态未知；优先考虑本地替代，或等待宿主状态确认。',
    });
  }

  const anyReady = tools.some((t) => t.readiness === 'ready' && t.declaredInCurrentStep);
  return {
    executed: false,
    networkCallMade: false,
    externalSuggestions,
    networkForbidden: Boolean(networkForbidden),
    anyReady,
    tools,
  };
}

/**
 * Bounded per-Agent temporary ledger of host-observed external sources.
 */
export class ExternalSourceLedger {
  constructor({
    agentId = null,
    maxEntries = DEFAULT_MAX_SOURCES,
    ttlMs = DEFAULT_SOURCE_TTL_MS,
  } = {}) {
    this.agentId = agentId;
    this.maxEntries = Math.max(1, Math.min(64, maxEntries));
    this.ttlMs = Math.max(1000, ttlMs);
    this.entries = new Map();
    this.auditLog = [];
    this._seq = 0;
  }

  _appendAudit(type, sourceId, detail = {}) {
    this.auditLog.push({
      seq: ++this._seq,
      type,
      sourceId,
      at: Date.now(),
      ...detail,
    });
    if (this.auditLog.length > 128) this.auditLog.shift();
  }

  _evictIfNeeded() {
    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      this.entries.delete(oldestKey);
      this._appendAudit('source_evicted', oldestKey);
    }
  }

  _matchesAgent(entry, agentId) {
    if (!entry.agentId) return true;
    const caller = agentId ?? this.agentId;
    return caller === entry.agentId;
  }

  /**
   * Record host-observed result from a native web tool (`tools/result`).
   * Never records unverified URLs claimed only in model prose as `source_observed`.
   */
  observeWebToolResult({
    toolName,
    callId = null,
    agentId = null,
    isError = false,
    errorCode = null,
    args = null,
    result = null,
    now = Date.now(),
  } = {}) {
    if (!DSH_WEB_TOOLS.includes(toolName)) return [];
    if (this.agentId && agentId && agentId !== this.agentId) {
      return [];
    }

    if (isError) {
      this._appendAudit('web_tool_failed', null, {
        toolName,
        callId: callId ? String(callId).slice(0, 32) : null,
        errorCode: errorCode ?? 'TOOL_ERROR',
      });
      return [];
    }

    const items = [];
    if (Array.isArray(result?.sources)) {
      // Real @deepseek-ai/dsh-web WebSearchResult shape: { sources: WebSearchSource[], content?, truncated }
      result.sources.forEach((item, idx) => items.push({ item, index: idx, contentKind: 'summary' }));
    } else if (Array.isArray(result?.results)) {
      result.results.forEach((item, idx) => items.push({ item, index: idx, contentKind: 'summary' }));
    } else if (Array.isArray(result?.items)) {
      result.items.forEach((item, idx) => items.push({ item, index: idx, contentKind: 'summary' }));
    } else if (Array.isArray(result)) {
      result.forEach((item, idx) => items.push({ item, index: idx, contentKind: 'summary' }));
    } else if (result && typeof result === 'object') {
      const hasBody =
        typeof result?.body?.content === 'string' ||
        typeof result?.content === 'string' ||
        typeof result?.text === 'string' ||
        typeof result?.snippet === 'string' ||
        typeof result?.summary === 'string';
      const hasUrl = Boolean(result?.finalUrl || result?.redirectedUrl || result?.url || result?.href);
      if (hasBody || hasUrl) {
        items.push({
          item: result,
          index: 0,
          contentKind: toolName === 'web_fetch' || toolName === 'fetch_url' ? 'full_text' : 'summary',
        });
      }
    }

    const ownerAgentId = this.agentId ?? agentId ?? null;
    const recorded = [];

    for (const { item, index, contentKind } of items.slice(0, 10)) {
      const hostConfirmedUrl = item?.finalUrl ?? item?.redirectedUrl ?? item?.url ?? item?.href ?? null;
      const rawUrl = hostConfirmedUrl ?? args?.url ?? null;
      const urlConfirmedByHost = Boolean(hostConfirmedUrl);
      const sanitized = sanitizePublicUrl(rawUrl);
      const rawSnippet =
        item?.body?.content ??
        item?.summary ??
        item?.snippet ??
        item?.text ??
        item?.content ??
        '';
      const httpStatus = Number.isInteger(item?.statusCode) ? item.statusCode : null;
      const textCheck = inspectUntrustedWebText(typeof rawSnippet === 'string' ? rawSnippet : '');
      const contentDigest = rawSnippet
        ? createHash('sha256').update(String(rawSnippet)).digest('hex').slice(0, 16)
        : null;

      // Dedup or detect conflicting content for same public (domain, publicPath) within same Agent.
      let conflictWith = null;
      if (!sanitized.sensitive && sanitized.domain) {
        let duplicateOf = null;
        for (const existing of this.entries.values()) {
          if (existing.status !== 'source_observed' || existing.stale || now >= existing.expiresAt) continue;
          if (existing.agentId !== ownerAgentId) continue;
          if (existing.domain !== sanitized.domain || existing.publicPath !== sanitized.publicPath) continue;
          if (contentDigest && existing.contentDigest === contentDigest) {
            duplicateOf = existing;
            break;
          }
          if (contentDigest && existing.contentDigest && existing.contentDigest !== contentDigest) {
            conflictWith = existing.sourceId;
          }
        }
        if (duplicateOf) {
          duplicateOf.observedAt = now;
          duplicateOf.expiresAt = now + this.ttlMs;
          this._appendAudit('source_duplicate', duplicateOf.sourceId, { toolName });
          recorded.push({ ...this._toPublicSummary(duplicateOf), duplicate: true });
          continue;
        }
      }

      const sourceId = `src_${randomUUID().slice(0, 10)}`;
      const sourceStatus = httpStatus !== null && httpStatus >= 400 ? 'source_http_error' : 'source_observed';
      const entry = {
        sourceId,
        agentId: ownerAgentId,
        toolName,
        callId: callId ? String(callId).slice(0, 32) : null,
        itemIndex: index,
        contentKind,
        status: sourceStatus,
        ...(httpStatus !== null ? { httpStatus } : {}),
        evidenceLevel: 'source_observed',
        untrustedData: true,
        grantsPermission: false,
        verifiesClaim: false,
        suspectedDirectiveInjection: textCheck.suspectedDirectiveInjection,
        urlConfirmedByHost,
        domain: sanitized.domain,
        publicPath: sanitized.publicPath,
        sensitive: sanitized.sensitive,
        redacted: sanitized.redacted,
        contentDigest,
        conflictWith,
        observedAt: now,
        expiresAt: now + this.ttlMs,
        stale: false,
      };

      this._evictIfNeeded();
      this.entries.set(sourceId, entry);
      this._appendAudit('source_observed', sourceId, {
        toolName,
        contentKind,
        suspectedDirectiveInjection: textCheck.suspectedDirectiveInjection,
        ...(conflictWith ? { conflictWith } : {}),
      });
      recorded.push(this._toPublicSummary(entry));
    }

    return recorded;
  }

  /**
   * Record an unverified model-stated reference (never upgraded to `source_observed`).
   */
  recordUnverifiedClaim({ label = null, agentId = null, now = Date.now() } = {}) {
    const sourceId = `claim_${randomUUID().slice(0, 10)}`;
    const entry = {
      sourceId,
      agentId: this.agentId ?? agentId ?? null,
      toolName: null,
      callId: null,
      itemIndex: null,
      contentKind: 'claim_only',
      status: 'unverified_claim',
      evidenceLevel: 'claim_only',
      untrustedData: true,
      grantsPermission: false,
      verifiesClaim: false,
      suspectedDirectiveInjection: false,
      urlConfirmedByHost: false,
      domain: null,
      publicPath: null,
      sensitive: false,
      redacted: true,
      label: typeof label === 'string' ? label.slice(0, 80) : null,
      contentDigest: null,
      conflictWith: null,
      observedAt: now,
      expiresAt: now + this.ttlMs,
      stale: false,
    };
    this._evictIfNeeded();
    this.entries.set(sourceId, entry);
    return this._toPublicSummary(entry);
  }

  expireStale(now = Date.now()) {
    let expired = 0;
    for (const [id, entry] of this.entries) {
      if (now >= entry.expiresAt && !entry.stale) {
        entry.stale = true;
        entry.status = 'stale';
        expired += 1;
        this._appendAudit('source_expired', id);
      }
    }
    return expired;
  }

  getSource(sourceId, { agentId = null, now = Date.now() } = {}) {
    const entry = this.entries.get(sourceId);
    if (!entry) return null;
    if (!this._matchesAgent(entry, agentId)) return null;
    if (now >= entry.expiresAt && !entry.stale) {
      entry.stale = true;
      entry.status = 'stale';
    }
    return this._toPublicSummary(entry);
  }

  isVerifiedObservedSource(sourceId, { agentId = null, now = Date.now() } = {}) {
    const entry = this.entries.get(sourceId);
    if (!entry) return false;
    if (!this._matchesAgent(entry, agentId)) return false;
    if (now >= entry.expiresAt || entry.stale) return false;
    return entry.status === 'source_observed';
  }

  listSources({
    agentId = null,
    limit = 16,
    includeStale = false,
    includeExpired = false,
    now = Date.now(),
  } = {}) {
    this.expireStale(now);
    const showStale = Boolean(includeStale || includeExpired);
    const out = [];
    for (const entry of this.entries.values()) {
      if (!this._matchesAgent(entry, agentId)) continue;
      if (!showStale && entry.stale) continue;
      out.push(this._toPublicSummary(entry));
    }
    return out.slice(-Math.max(1, Math.min(32, limit)));
  }

  forgetSource(sourceId, { agentId = null, reason = 'user_requested' } = {}) {
    const entry = this.entries.get(sourceId);
    if (!entry) {
      return { forgotten: false, sourceId };
    }
    if (!this._matchesAgent(entry, agentId)) {
      return { forgotten: false, sourceId, code: 'AGENT_MISMATCH' };
    }
    this.entries.delete(sourceId);
    this._appendAudit('source_forgotten', sourceId, { reason });
    return { forgotten: true, sourceId };
  }

  clear() {
    const count = this.entries.size;
    this.entries.clear();
    if (count > 0) this._appendAudit('sources_cleared', null, { count });
    return count;
  }

  _toPublicSummary(entry) {
    return {
      sourceId: entry.sourceId,
      toolName: entry.toolName,
      contentKind: entry.contentKind,
      status: entry.status,
      ...(entry.httpStatus !== undefined ? { httpStatus: entry.httpStatus } : {}),
      evidenceLevel: entry.evidenceLevel,
      untrustedData: true,
      grantsPermission: false,
      verifiesClaim: false,
      suspectedDirectiveInjection: entry.suspectedDirectiveInjection,
      urlConfirmedByHost: Boolean(entry.urlConfirmedByHost),
      domain: entry.sensitive ? null : entry.domain,
      publicPath: entry.sensitive ? null : entry.publicPath,
      redacted: entry.redacted,
      contentDigest: entry.contentDigest,
      ...(entry.conflictWith ? { conflictWith: entry.conflictWith } : {}),
      observedAt: entry.observedAt,
      expiresAt: entry.expiresAt,
      stale: entry.stale,
    };
  }
}

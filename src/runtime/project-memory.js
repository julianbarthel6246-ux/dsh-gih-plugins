/**
 * Opt-In Cross-Session Project Memory (GIH-DSH v3.4, W5).
 *
 * Hard boundaries:
 * - Default `projectMemory: 'off'` -> zero storage open, zero reads, zero writes.
 * - Uses ONLY DSH `ctx.storage.domain` / `ctx.storageDomain` (`open(spec)` with `global` + `table`).
 *   If unavailable, reports `memory: 'unavailable'` and NEVER writes to arbitrary local files.
 * - Irreversible per-project alias: `HMAC-SHA256(randomSalt, normalizedProjectRoot).slice(0, 16)`.
 * - Strict short structured facts allowlist ONLY (`status: 'verified' | 'refuted'`,
 *   `summary <= 280 chars`); rejects raw prompts, absolute paths, secrets, and unverified hypotheses.
 * - Hard caps: 100 entries per projectAlias, 30-day TTL, max 1 recalled per task.
 * - Delete/clear deletes durable records, bumps `memoryEpoch`, and clears cache immediately.
 */

import { createHmac, randomBytes, randomUUID } from 'node:crypto';

export const PROJECT_MEMORY_DOMAIN_NAME = 'gih_project_memory';
export const PROJECT_MEMORY_MAX_ENTRIES = 100;
export const PROJECT_MEMORY_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const PROJECT_MEMORY_MAX_SUMMARY_CHARS = 280;

const SECRET_LIKE_RE = /(sk-[a-zA-Z0-9]{16,}|ghp_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/;
const ABS_PATH_RE = /(?:^|\s)(?:[A-Za-z]:\\|\/Users\/|\/home\/|\/root\/|\\\\[^\\]+\\)/;

function makeZodLikeSchema(checkFn) {
  return {
    safeParse(value) {
      const res = checkFn(value);
      if (res.ok) return { success: true, data: res.data };
      return {
        success: false,
        error: {
          message: res.error,
          issues: [{ message: res.error, path: [] }],
        },
      };
    },
    parse(value) {
      const res = checkFn(value);
      if (!res.ok) throw new Error(res.error);
      return res.data;
    },
  };
}

export function validateMetaRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'Meta record must be an object (not null).' };
  }
  if (typeof value.salt !== 'string' || value.salt.length < 16) {
    return { ok: false, error: 'Meta salt must be a random hex string >= 16 chars.' };
  }
  if (!Number.isInteger(value.memoryEpoch) || value.memoryEpoch < 1) {
    return { ok: false, error: 'Meta memoryEpoch must be a positive integer.' };
  }
  return { ok: true, data: { salt: value.salt, memoryEpoch: value.memoryEpoch } };
}

export function validateFactRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'Fact record must be a plain object.' };
  }
  const allowedKeys = new Set([
    'id', 'projectAlias', 'status', 'topic', 'capabilityId',
    'summary', 'contractHash', 'createdAt', 'expiresAt', 'memoryEpoch',
  ]);
  for (const k of Object.keys(value)) {
    if (!allowedKeys.has(k)) {
      return { ok: false, error: `Disallowed field '${k}' in project memory fact.` };
    }
  }
  if (typeof value.id !== 'string' || !value.id.trim()) {
    return { ok: false, error: 'Fact id is required.' };
  }
  if (typeof value.projectAlias !== 'string' || !/^[a-f0-9]{16}$/.test(value.projectAlias)) {
    return { ok: false, error: 'projectAlias must be a 16-char lowercase hex HMAC digest.' };
  }
  if (value.status !== 'verified' && value.status !== 'refuted') {
    return { ok: false, error: 'Fact status must be verified or refuted.' };
  }
  if (typeof value.topic !== 'string' || !value.topic.trim() || value.topic.length > 64) {
    return { ok: false, error: 'Fact topic must be 1..64 chars.' };
  }
  if (typeof value.summary !== 'string' || !value.summary.trim() || value.summary.length > PROJECT_MEMORY_MAX_SUMMARY_CHARS) {
    return { ok: false, error: `Fact summary must be 1..${PROJECT_MEMORY_MAX_SUMMARY_CHARS} chars.` };
  }
  if (SECRET_LIKE_RE.test(value.summary) || SECRET_LIKE_RE.test(value.topic)) {
    return { ok: false, error: 'Secret-like material rejected from project memory.' };
  }
  if (ABS_PATH_RE.test(value.summary)) {
    return { ok: false, error: 'Absolute local path rejected from project memory.' };
  }
  if (!Number.isSafeInteger(value.createdAt) || !Number.isSafeInteger(value.expiresAt)) {
    return { ok: false, error: 'createdAt and expiresAt must be safe integer timestamps.' };
  }
  if (!Number.isInteger(value.memoryEpoch) || value.memoryEpoch < 1) {
    return { ok: false, error: 'memoryEpoch must be a positive integer.' };
  }
  return {
    ok: true,
    data: {
      id: value.id,
      projectAlias: value.projectAlias,
      status: value.status,
      topic: value.topic.trim(),
      ...(value.capabilityId ? { capabilityId: String(value.capabilityId).slice(0, 80) } : {}),
      summary: value.summary.trim(),
      ...(value.contractHash ? { contractHash: String(value.contractHash).slice(0, 64) } : {}),
      createdAt: value.createdAt,
      expiresAt: value.expiresAt,
      memoryEpoch: value.memoryEpoch,
    },
  };
}

export function buildProjectMemoryDomainSpec() {
  return {
    name: PROJECT_MEMORY_DOMAIN_NAME,
    version: 1,
    layout: 'per-record',
    invalidRecords: 'backup-and-skip',
    global: {
      schema: makeZodLikeSchema(validateMetaRecord),
      initial: { salt: '', memoryEpoch: 1 },
    },
    tables: {
      facts: {
        valueSchema: makeZodLikeSchema(validateFactRecord),
      },
    },
  };
}

export class ProjectMemoryStore {
  constructor({ mode = 'off', storageDomain = null } = {}) {
    this.mode = mode === 'project' ? 'project' : 'off';
    this.storageDomain = storageDomain;
    this.domain = null;
    this.status = this.mode === 'off' ? 'off' : (storageDomain?.open ? 'ready_lazy' : 'unavailable');
    this._salt = null;
    this._memoryEpoch = 1;
    this._cache = new Map(); // id -> fact (invalidated on clear/epoch bump)
    this._openPromise = null;
  }

  getStatusString() {
    if (this.mode === 'off') return 'off';
    if (!this.storageDomain || typeof this.storageDomain.open !== 'function') return 'unavailable';
    if (this.status === 'error') return 'degraded';
    return 'project';
  }

  async ensureOpen() {
    if (this.mode !== 'project') return { ok: false, status: 'off' };
    if (!this.storageDomain || typeof this.storageDomain.open !== 'function') {
      this.status = 'unavailable';
      return { ok: false, status: 'unavailable' };
    }
    if (this.domain) return { ok: true, domain: this.domain };
    if (!this._openPromise) {
      this._openPromise = (async () => {
        try {
          const spec = buildProjectMemoryDomainSpec();
          const opened = await this.storageDomain.open(spec);
          this.domain = opened;
          const meta = opened.global.get();
          if (meta && typeof meta.salt === 'string' && meta.salt.length >= 16) {
            this._salt = meta.salt;
            this._memoryEpoch = Number.isInteger(meta.memoryEpoch) && meta.memoryEpoch >= 1 ? meta.memoryEpoch : 1;
          } else {
            this._salt = randomBytes(32).toString('hex');
            this._memoryEpoch = 1;
            await opened.global.set({ salt: this._salt, memoryEpoch: this._memoryEpoch });
          }
          this._reloadCacheFromTable();
          this.status = 'open';
          return { ok: true, domain: opened };
        } catch (err) {
          this.status = 'error';
          this._openPromise = null;
          return { ok: false, status: 'error', error: err instanceof Error ? err.message : String(err) };
        }
      })();
    }
    return this._openPromise;
  }

  _reloadCacheFromTable() {
    this._cache.clear();
    if (!this.domain) return;
    const table = this.domain.table('facts');
    const now = Date.now();
    for (const [key, val] of table.entries()) {
      if (!val || val.expiresAt <= now || val.memoryEpoch > this._memoryEpoch) continue;
      this._cache.set(key, val);
    }
  }

  computeProjectAlias(projectRoot) {
    if (!this._salt || !projectRoot) return null;
    const normalized = String(projectRoot).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return createHmac('sha256', this._salt).update(normalized).digest('hex').slice(0, 16);
  }

  async recordFact({
    projectRoot,
    status,
    topic,
    capabilityId = undefined,
    summary,
    contractHash = undefined,
    now = Date.now(),
  }) {
    if (this.mode !== 'project') return { ok: false, code: 'MEMORY_OFF' };
    const opened = await this.ensureOpen();
    if (!opened.ok) return { ok: false, code: 'MEMORY_UNAVAILABLE', error: opened.error };

    const projectAlias = this.computeProjectAlias(projectRoot);
    if (!projectAlias) return { ok: false, code: 'INVALID_PROJECT_ROOT' };

    const id = `pm_${randomUUID().slice(0, 12)}`;
    const candidate = {
      id,
      projectAlias,
      status,
      topic,
      ...(capabilityId ? { capabilityId } : {}),
      summary,
      ...(contractHash ? { contractHash } : {}),
      createdAt: now,
      expiresAt: now + PROJECT_MEMORY_TTL_MS,
      memoryEpoch: this._memoryEpoch,
    };

    const validated = validateFactRecord(candidate);
    if (!validated.ok) {
      return { ok: false, code: 'INVALID_MEMORY_FACT', error: validated.error };
    }

    const table = this.domain.table('facts');
    const capturedEpoch = this._memoryEpoch;

    // Enforce TTL & 100-entry cap per projectAlias (evict oldest first).
    const existingForProject = [...this._cache.values()]
      .filter((f) => f.projectAlias === projectAlias)
      .sort((a, b) => a.createdAt - b.createdAt);
    while (existingForProject.length >= PROJECT_MEMORY_MAX_ENTRIES) {
      const oldest = existingForProject.shift();
      if (oldest) {
        await table.delete(oldest.id);
        this._cache.delete(oldest.id);
      }
    }

    // Reject stale in-flight writes if clearProject/forgetFact/close ran concurrently.
    if (this.mode !== 'project' || !this.domain || this._memoryEpoch !== capturedEpoch) {
      return { ok: false, code: 'MEMORY_EPOCH_STALE' };
    }

    await table.put(id, validated.data);
    if (this.mode !== 'project' || !this.domain || this._memoryEpoch !== capturedEpoch) {
      await table.delete(id).catch(() => {});
      return { ok: false, code: 'MEMORY_EPOCH_STALE' };
    }
    this._cache.set(id, validated.data);
    return { ok: true, id, projectAlias, fact: validated.data };
  }

  /**
   * Recall at most ONE highest-relevance non-expired fact for `(projectRoot, query/capabilityId)`.
   */
  async recallOne({ projectRoot, query = '', capabilityId = null, now = Date.now() }) {
    if (this.mode !== 'project') return null;
    const opened = await this.ensureOpen();
    if (!opened.ok) return null;

    const projectAlias = this.computeProjectAlias(projectRoot);
    if (!projectAlias) return null;

    const qLower = String(query ?? '').toLowerCase();
    let best = null;
    let bestScore = 0;

    for (const fact of this._cache.values()) {
      if (fact.projectAlias !== projectAlias) continue;
      if (fact.expiresAt <= now) continue;
      if (fact.memoryEpoch > this._memoryEpoch) continue;

      let score = 0;
      if (capabilityId && fact.capabilityId === capabilityId) score += 10;
      if (qLower && fact.topic && qLower.includes(fact.topic.toLowerCase())) score += 5;
      if (qLower && fact.summary && qLower.split(/\s+/).some((tok) => tok.length >= 3 && fact.summary.toLowerCase().includes(tok))) {
        score += 2;
      }
      if (fact.status === 'refuted') score += 1;
      if (score > bestScore || (score === bestScore && score > 0 && fact.createdAt > (best?.createdAt ?? 0))) {
        best = fact;
        bestScore = score;
      }
    }
    return bestScore > 0 ? { ...best } : null;
  }

  async listFacts({ projectRoot, now = Date.now() }) {
    if (this.mode !== 'project') return [];
    const opened = await this.ensureOpen();
    if (!opened.ok) return [];
    const projectAlias = this.computeProjectAlias(projectRoot);
    if (!projectAlias) return [];
    return [...this._cache.values()]
      .filter((f) => f.projectAlias === projectAlias && f.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((f) => ({ ...f }));
  }

  async forgetFact(id) {
    if (this.mode !== 'project') return { ok: false, code: 'MEMORY_OFF' };
    const opened = await this.ensureOpen();
    if (!opened.ok) return { ok: false, code: 'MEMORY_UNAVAILABLE' };
    const table = this.domain.table('facts');
    const deleted = await table.delete(id);
    this._cache.delete(id);
    this._memoryEpoch += 1;
    await this.domain.global.set({ salt: this._salt, memoryEpoch: this._memoryEpoch });
    return { ok: true, deleted, memoryEpoch: this._memoryEpoch };
  }

  async clearProject(projectRoot) {
    if (this.mode !== 'project') return { ok: false, code: 'MEMORY_OFF', cleared: 0 };
    const opened = await this.ensureOpen();
    if (!opened.ok) return { ok: false, code: 'MEMORY_UNAVAILABLE', cleared: 0 };
    const projectAlias = this.computeProjectAlias(projectRoot);
    const table = this.domain.table('facts');
    let cleared = 0;
    for (const [id, fact] of [...this._cache.entries()]) {
      if (!projectAlias || fact.projectAlias === projectAlias) {
        await table.delete(id);
        this._cache.delete(id);
        cleared += 1;
      }
    }
    this._memoryEpoch += 1;
    await this.domain.global.set({ salt: this._salt, memoryEpoch: this._memoryEpoch });
    return { ok: true, cleared, memoryEpoch: this._memoryEpoch };
  }

  async close() {
    this._cache.clear();
    if (this.domain && typeof this.domain.close === 'function') {
      try {
        await this.domain.close();
      } finally {
        this.domain = null;
        this._openPromise = null;
      }
    }
  }
}

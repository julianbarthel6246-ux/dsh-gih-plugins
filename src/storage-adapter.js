/**
 * Unified Storage Adapter (Zero-Dependency ESM).
 * Supports DSH `ctx.storageDomain` when present, local filesystem directory (`baseDir`),
 * or in-memory fallback with identical namespace/key and append-only JSONL log APIs.
 */

import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const VALID_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

function validateSegment(value, label) {
  if (typeof value !== 'string') {
    throw new TypeError(`StorageAdapter requires a string ${label}.`);
  }
  const str = value.trim();
  if (!str || str === '.' || str === '..' || !VALID_SEGMENT_RE.test(str)) {
    throw new Error(`Invalid ${label} '${value}': must match ^[a-zA-Z0-9._-]+$ and not be '.' or '..'.`);
  }
  return str;
}

/**
 * Check whether an object implements the DSH `DomainFacility` interface (`open(spec)`),
 * distinguishing it from legacy flat `{ get, set, delete, list }` storage mocks.
 */
export function isDshDomainFacility(candidate) {
  return Boolean(candidate && typeof candidate === 'object' && typeof candidate.open === 'function');
}

export class StorageAdapter {
  constructor({ ctx = null, baseDir = null } = {}) {
    this.ctx = ctx;
    const nestedDomain = ctx?.storage?.domain ?? null;
    const topDomain = ctx?.storageDomain ?? null;
    this.domainFacility = isDshDomainFacility(nestedDomain)
      ? nestedDomain
      : isDshDomainFacility(topDomain)
        ? topDomain
        : null;
    this.storageDomain = this.domainFacility ? null : topDomain;
    this.baseDir = baseDir;
    this._memoryKv = new Map();
    this._memoryLogs = new Map();

    if (this.domainFacility) {
      this.backend = 'dsh-domain-facility';
    } else if (this.storageDomain) {
      for (const method of ['get', 'set', 'delete', 'list']) {
        if (typeof this.storageDomain[method] !== 'function') {
          throw new TypeError(`Invalid ctx.storageDomain: missing required method '${method}'.`);
        }
      }
      this.backend = 'dsh-storage-domain';
    } else if (this.baseDir) {
      this.backend = 'filesystem';
      mkdirSync(this.baseDir, { recursive: true });
    } else {
      this.backend = 'memory';
    }
  }

  _nsDir(ns) {
    return join(this.baseDir, ns);
  }

  _keyPath(ns, key) {
    return join(this.baseDir, ns, `${key}.json`);
  }

  _logPath(ns) {
    return join(this.baseDir, ns, '_log.jsonl');
  }

  async get(namespace, key) {
    const ns = validateSegment(namespace, 'namespace');
    const k = validateSegment(key, 'key');

    if (this.storageDomain) {
      return this.storageDomain.get(`${ns}:${k}`);
    }

    if (this.baseDir) {
      try {
        return JSON.parse(readFileSync(this._keyPath(ns, k), 'utf8'));
      } catch (err) {
        if (err.code === 'ENOENT') return undefined;
        throw err;
      }
    }

    const bucket = this._memoryKv.get(ns);
    return bucket?.has(k) ? structuredClone(bucket.get(k)) : undefined;
  }

  async set(namespace, key, value) {
    const ns = validateSegment(namespace, 'namespace');
    const k = validateSegment(key, 'key');

    if (this.storageDomain) {
      await this.storageDomain.set(`${ns}:${k}`, value);
      return value;
    }

    if (this.baseDir) {
      mkdirSync(this._nsDir(ns), { recursive: true });
      const filePath = this._keyPath(ns, k);
      const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmpPath, JSON.stringify(value, null, 2), 'utf8');
      try {
        renameSync(tmpPath, filePath);
      } catch (err) {
        try {
          unlinkSync(tmpPath);
        } catch (cleanupErr) {
          if (cleanupErr.code !== 'ENOENT') throw cleanupErr;
        }
        throw err;
      }
      return value;
    }

    let bucket = this._memoryKv.get(ns);
    if (!bucket) {
      bucket = new Map();
      this._memoryKv.set(ns, bucket);
    }
    bucket.set(k, structuredClone(value));
    return value;
  }

  async delete(namespace, key) {
    const ns = validateSegment(namespace, 'namespace');
    const k = validateSegment(key, 'key');

    if (this.storageDomain) {
      return Boolean(await this.storageDomain.delete(`${ns}:${k}`));
    }

    if (this.baseDir) {
      try {
        unlinkSync(this._keyPath(ns, k));
        return true;
      } catch (err) {
        if (err.code === 'ENOENT') return false;
        throw err;
      }
    }

    return this._memoryKv.get(ns)?.delete(k) ?? false;
  }

  async list(namespace) {
    const ns = validateSegment(namespace, 'namespace');

    if (this.storageDomain) {
      const prefix = `${ns}:`;
      const keys = await this.storageDomain.list(prefix);
      return keys.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
    }

    if (this.baseDir) {
      let files;
      try {
        files = readdirSync(this._nsDir(ns));
      } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
      }
      return files
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .sort();
    }

    const bucket = this._memoryKv.get(ns);
    return bucket ? [...bucket.keys()].sort() : [];
  }

  async appendLog(namespace, record = {}) {
    const ns = validateSegment(namespace, 'namespace');
    const entry = {
      ...structuredClone(record),
      ts: new Date().toISOString(),
    };

    if (this.storageDomain?.appendLog) {
      await this.storageDomain.appendLog(ns, entry);
      return entry;
    }

    if (this.baseDir) {
      mkdirSync(this._nsDir(ns), { recursive: true });
      appendFileSync(this._logPath(ns), `${JSON.stringify(entry)}\n`, 'utf8');
      return entry;
    }

    let list = this._memoryLogs.get(ns);
    if (!list) {
      list = [];
      this._memoryLogs.set(ns, list);
    }
    list.push(entry);
    return entry;
  }

  async readLog(namespace, { limit } = {}) {
    const ns = validateSegment(namespace, 'namespace');

    if (this.storageDomain?.readLog) {
      return await this.storageDomain.readLog(ns, { limit });
    }

    let entries = [];
    if (this.baseDir) {
      try {
        const raw = readFileSync(this._logPath(ns), 'utf8');
        entries = raw
          .split(/\r?\n/)
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line));
      } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
      }
    } else {
      entries = (this._memoryLogs.get(ns) ?? []).map((r) => structuredClone(r));
    }

    if (limit !== undefined) {
      if (!Number.isInteger(limit) || limit <= 0) return [];
      return entries.slice(-limit);
    }
    return entries;
  }
}

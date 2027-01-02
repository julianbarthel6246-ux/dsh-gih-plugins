/**
 * Native File Target Extraction, Resolution, Fingerprinting & Overlap Check
 * (GIH-DSH v3.4, W3).
 *
 * - Extracts targets from `write`, `edit`, and `apply_patch` (using `@deepseek-ai/dsh-fs-patch`
 *   `parsePatch` when installed, with a strict header parser fallback rejecting malformed patches).
 * - Resolves targets via host `fs.resolve` + `fs.lstat`/`fs.stat` to capture canonical
 *   `targetKey` and pre-approval fingerprint for TOCTOU target-replacement detection (C16).
 * - Handles Windows drive letters, case-insensitivity, UNC paths, `.`/`..`, trailing slashes,
 *   parent symlinks for missing files, and `moveTo` destinations.
 * - Conservative overlap check: `src/a.txt` overlaps `src/./a.txt` (C06) and `src` (parent),
 *   and does NOT overlap `src/ab.txt` (C08).
 */

import { existsSync, realpathSync } from 'node:fs';
import { dirname, basename, posix as pathPosix, resolve as nodeResolve } from 'node:path';

let _cachedParsePatch = undefined;

async function getDshParsePatch() {
  if (_cachedParsePatch !== undefined) return _cachedParsePatch;
  try {
    const mod = await import('@deepseek-ai/dsh-fs-patch');
    _cachedParsePatch = typeof mod?.parsePatch === 'function' ? mod.parsePatch : null;
  } catch {
    _cachedParsePatch = null;
  }
  return _cachedParsePatch;
}

/**
 * Strict fallback parser for DSH unified patch envelope when `@deepseek-ai/dsh-fs-patch`
 * is not resolvable in standalone tests. Rejects missing envelope or unknown `***` headers.
 */
function fallbackParsePatchHeaders(input) {
  if (typeof input !== 'string') {
    throw new Error('apply_patch input must be a string.');
  }
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  let end = lines.length - 1;
  while (start <= end && lines[start].trim() === '') start += 1;
  while (end >= start && lines[end].trim() === '') end -= 1;
  if (start > end || lines[start] !== '*** Begin Patch' || lines[end] !== '*** End Patch') {
    throw new Error('Patch must begin with "*** Begin Patch" and end with "*** End Patch".');
  }
  const ops = [];
  let inUpdate = false;
  for (let i = start + 1; i < end; i += 1) {
    const line = lines[i];
    if (line.startsWith('*** Add File: ')) {
      const p = line.slice('*** Add File: '.length).trim();
      if (!p) throw new Error('Empty Add File path.');
      ops.push({ kind: 'add', path: p });
      inUpdate = false;
    } else if (line.startsWith('*** Delete File: ')) {
      const p = line.slice('*** Delete File: '.length).trim();
      if (!p) throw new Error('Empty Delete File path.');
      ops.push({ kind: 'delete', path: p });
      inUpdate = false;
    } else if (line.startsWith('*** Update File: ')) {
      const p = line.slice('*** Update File: '.length).trim();
      if (!p) throw new Error('Empty Update File path.');
      ops.push({ kind: 'update', path: p });
      inUpdate = true;
    } else if (line.startsWith('*** Move to: ')) {
      if (!inUpdate || ops.length === 0) throw new Error('Move to must follow Update File.');
      const p = line.slice('*** Move to: '.length).trim();
      if (!p) throw new Error('Empty Move to path.');
      ops[ops.length - 1].moveTo = p;
    } else if (line === '*** End of File') {
      continue;
    } else if (line.startsWith('***')) {
      throw new Error(`Unknown patch directive: ${line}`);
    }
  }
  if (ops.length === 0) {
    throw new Error('Patch contains no file operations.');
  }
  return ops;
}

/**
 * Extract raw target paths from a `write`, `edit`, or `apply_patch` tool call.
 */
export async function extractRawFileTargets(fsKind, args) {
  if (!args || typeof args !== 'object') {
    return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'Missing file tool arguments.' };
  }
  if (fsKind === 'write' || fsKind === 'edit') {
    const fp = args.file_path;
    if (typeof fp !== 'string' || !fp.trim() || fp.includes('\0')) {
      return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: `Invalid file_path for ${fsKind}.` };
    }
    return { ok: true, targets: [{ op: fsKind, path: fp }] };
  }
  if (fsKind === 'apply_patch') {
    const input = args.input;
    if (typeof input !== 'string' || !input.trim() || input.includes('\0')) {
      return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'Invalid input for apply_patch.' };
    }
    try {
      const parsePatch = await getDshParsePatch();
      const ops = parsePatch ? parsePatch(input) : fallbackParsePatchHeaders(input);
      if (!Array.isArray(ops) || ops.length === 0) {
        return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'apply_patch parsed zero operations.' };
      }
      const targets = [];
      for (const op of ops) {
        if (!op?.path || typeof op.path !== 'string' || op.path.includes('\0')) {
          return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'apply_patch contains invalid target path.' };
        }
        targets.push({ op: op.kind ?? 'update', path: op.path });
        if (op.moveTo !== undefined) {
          if (typeof op.moveTo !== 'string' || !op.moveTo.trim() || op.moveTo.includes('\0')) {
            return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'apply_patch contains invalid moveTo path.' };
          }
          targets.push({ op: 'move_to', path: op.moveTo });
        }
      }
      return { ok: true, targets };
    } catch (err) {
      return {
        ok: false,
        code: 'GIH_UNRESOLVABLE_TARGET',
        error: `Failed to parse apply_patch: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: `Unsupported fsKind '${String(fsKind)}'.` };
}

/**
 * Synchronous extraction for `write` and `edit` (used only if `tools/pre-execute` did not run).
 */
export function extractRawFileTargetsSync(fsKind, args) {
  if (!args || typeof args !== 'object') {
    return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'Missing file tool arguments.' };
  }
  if (fsKind === 'write' || fsKind === 'edit') {
    const fp = args.file_path;
    if (typeof fp !== 'string' || !fp.trim() || fp.includes('\0')) {
      return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: `Invalid file_path for ${fsKind}.` };
    }
    return { ok: true, targets: [{ op: fsKind, path: fp }] };
  }
  if (fsKind === 'apply_patch') {
    try {
      const ops = fallbackParsePatchHeaders(args.input);
      const targets = [];
      for (const op of ops) {
        if (!op?.path || op.path.includes('\0')) {
          return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'Invalid apply_patch target path.' };
        }
        targets.push({ op: op.kind, path: op.path });
        if (op.moveTo) {
          if (op.moveTo.includes('\0')) {
            return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'Invalid apply_patch moveTo path.' };
          }
          targets.push({ op: 'move_to', path: op.moveTo });
        }
      }
      return { ok: true, targets };
    } catch (err) {
      return {
        ok: false,
        code: 'GIH_UNRESOLVABLE_TARGET',
        error: `Failed to parse apply_patch: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: `Unsupported fsKind '${String(fsKind)}'.` };
}

const WIN_DRIVE_RE = /^([a-zA-Z]):(\/.*)?$/;
const UNC_RE = /^\/\/([^/]+)\/([^/]+)(\/.*)?$/;

/**
 * Normalize a path into a canonical key plus case-insensitive comparison key.
 * Handles POSIX paths, Windows drive letters, UNC paths, `.`/`..`, and trailing slashes.
 */
export function normalizeTargetKey(rawPath, { cwd = process.cwd() } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET' };
  }
  const slashTarget = rawPath.trim().replace(/\\/g, '/');
  const slashCwd = (typeof cwd === 'string' && cwd.trim() ? cwd.trim() : '/').replace(/\\/g, '/');

  let canonical;
  const uncTarget = slashTarget.match(UNC_RE);
  const uncCwd = slashCwd.match(UNC_RE);
  const driveTarget = slashTarget.match(WIN_DRIVE_RE);
  const driveCwd = slashCwd.match(WIN_DRIVE_RE);

  if (uncTarget) {
    const rest = pathPosix.resolve('/', uncTarget[3] || '/');
    canonical = `//${uncTarget[1]}/${uncTarget[2]}${rest === '/' ? '' : rest.replace(/\/+$/, '')}`;
  } else if (driveTarget) {
    const drive = driveTarget[1].toLowerCase();
    const rest = pathPosix.resolve('/', driveTarget[2] || '/');
    canonical = `${drive}:${rest === '/' ? '/' : rest.replace(/\/+$/, '')}`;
  } else if (uncCwd && !slashTarget.startsWith('/')) {
    const cwdRest = pathPosix.resolve('/', uncCwd[3] || '/');
    const resolved = pathPosix.resolve(cwdRest, slashTarget);
    canonical = `//${uncCwd[1]}/${uncCwd[2]}${resolved === '/' ? '' : resolved.replace(/\/+$/, '')}`;
  } else if (driveCwd && !slashTarget.startsWith('/')) {
    const drive = driveCwd[1].toLowerCase();
    const cwdRest = pathPosix.resolve('/', driveCwd[2] || '/');
    const resolved = pathPosix.resolve(cwdRest, slashTarget);
    canonical = `${drive}:${resolved === '/' ? '/' : resolved.replace(/\/+$/, '')}`;
  } else if (driveCwd && slashTarget.startsWith('/')) {
    const drive = driveCwd[1].toLowerCase();
    const resolved = pathPosix.resolve('/', slashTarget);
    canonical = `${drive}:${resolved === '/' ? '/' : resolved.replace(/\/+$/, '')}`;
  } else {
    const base = pathPosix.resolve('/', slashCwd);
    const resolved = pathPosix.resolve(base, slashTarget);
    canonical = resolved.replace(/\/+$/, '') || '/';
  }

  return {
    ok: true,
    canonical,
    lower: canonical.toLowerCase(),
  };
}

/**
 * Resolve symlinks on the target OR its nearest existing parent directory (for not-yet-created files).
 */
function resolveRealpathFallback(absPath) {
  try {
    const resolved = nodeResolve(absPath);
    if (existsSync(resolved)) {
      return realpathSync.native ? realpathSync.native(resolved) : realpathSync(resolved);
    }
    const missingParts = [];
    let cur = resolved;
    for (let i = 0; i < 64; i += 1) {
      const parent = dirname(cur);
      if (parent === cur) break;
      missingParts.unshift(basename(cur));
      cur = parent;
      if (existsSync(cur)) {
        const realBase = realpathSync.native ? realpathSync.native(cur) : realpathSync(cur);
        return nodeResolve(realBase, ...missingParts);
      }
    }
    return resolved;
  } catch {
    return absPath;
  }
}

/**
 * Resolve raw file targets via host `ctx.fs` (preferred) + capture pre-approval fingerprint for C16.
 */
export async function resolveFileTargets(rawTargets, {
  fs = null,
  workingDirectory = null,
  agent = null,
  signal = undefined,
} = {}) {
  let cwd = process.cwd();
  if (workingDirectory) {
    try {
      const ensured = typeof workingDirectory.ensure === 'function'
        ? await workingDirectory.ensure(agent)
        : typeof workingDirectory.get === 'function'
          ? workingDirectory.get(agent)
          : null;
      if (typeof ensured === 'string' && ensured.trim()) cwd = ensured.trim();
    } catch {
      // Keep process.cwd() fallback when session cwd unavailable.
    }
  }

  const resolved = [];
  for (const t of rawTargets) {
    if (!t?.path || typeof t.path !== 'string') {
      return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: 'Empty target path.' };
    }
    let targetKey = null;
    let fingerprint = null;
    if (fs && typeof fs.resolve === 'function') {
      try {
        const fsTarget = await fs.resolve(t.path, { cwd, signal });
        const rawKey = String(fsTarget?.targetKey ?? t.path);
        const norm = normalizeTargetKey(rawKey, { cwd });
        if (!norm.ok) {
          return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: `Unresolvable targetKey for '${t.path}'.` };
        }
        targetKey = norm;

        let lstatInfo = null;
        let statInfo = null;
        if (typeof fs.lstat === 'function') {
          try {
            lstatInfo = await fs.lstat(t.path, { cwd }, signal);
          } catch {
            lstatInfo = null;
          }
        }
        if (typeof fs.stat === 'function') {
          try {
            statInfo = await fs.stat(fsTarget, signal);
          } catch {
            statInfo = null;
          }
        }
        fingerprint = {
          targetKey: norm.lower,
          exists: Boolean(statInfo || lstatInfo),
          lstatType: lstatInfo?.type ?? 'absent',
          statType: statInfo?.type ?? 'absent',
          version: statInfo?.version ?? lstatInfo?.version ?? null,
        };
      } catch (err) {
        return {
          ok: false,
          code: 'GIH_UNRESOLVABLE_TARGET',
          error: `fs.resolve failed for '${t.path}': ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    } else {
      const joined = normalizeTargetKey(t.path, { cwd });
      if (!joined.ok) {
        return { ok: false, code: 'GIH_UNRESOLVABLE_TARGET', error: `Cannot normalize '${t.path}'.` };
      }
      const real = resolveRealpathFallback(joined.canonical);
      const normReal = normalizeTargetKey(real, { cwd });
      targetKey = normReal.ok ? normReal : joined;
      fingerprint = {
        targetKey: targetKey.lower,
        exists: existsSync(real),
        lstatType: existsSync(real) ? 'present' : 'absent',
        statType: existsSync(real) ? 'present' : 'absent',
        version: null,
      };
    }

    resolved.push({
      op: t.op,
      rawPath: t.path,
      canonical: targetKey.canonical,
      lower: targetKey.lower,
      fingerprint,
    });
  }

  return { ok: true, cwd, targets: resolved };
}

/**
 * Compare two normalized target keys (`{ lower }` or string) for overlap:
 * exact match OR parent/child directory containment.
 * `src/a.txt` overlaps `src/./a.txt` and `src`, and does NOT overlap `src/ab.txt`.
 */
export function targetKeysOverlap(a, b) {
  const la = typeof a === 'string' ? a.toLowerCase() : a?.lower;
  const lb = typeof b === 'string' ? b.toLowerCase() : b?.lower;
  if (!la || !lb) return true; // fail closed
  if (la === lb) return true;
  const aPrefix = la.endsWith('/') ? la : `${la}/`;
  const bPrefix = lb.endsWith('/') ? lb : `${lb}/`;
  return lb.startsWith(aPrefix) || la.startsWith(bPrefix);
}

/**
 * Compare a pre-approval fingerprint against a fresh fingerprint before dispatch (C16).
 * Returns true if the target identity or symlink target changed unexpectedly.
 */
export function hasTargetFingerprintChanged(before, after) {
  if (!before || !after) return false;
  if (before.targetKey !== after.targetKey) return true;
  if (before.lstatType !== after.lstatType) return true;
  if (before.statType !== after.statType) return true;
  if (before.version !== null && after.version !== null && String(before.version) !== String(after.version)) {
    return true;
  }
  return false;
}

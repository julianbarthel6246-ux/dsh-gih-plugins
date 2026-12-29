import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB safety cap for hashing
const MAX_GLOB_PATTERN_LENGTH = 256;
const MAX_GLOBSTAR_SEGMENTS = 4;
const DEFAULT_MAX_VISITED_ENTRIES = 4096;
const DEFAULT_MAX_WALK_DEPTH = 16;
const IGNORED_WALK_DIRS = new Set(['.git', 'node_modules', '.venv', 'dist', 'target']);
function isOutsideRoot(rel) {
    return rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || path.isAbsolute(rel);
}
/**
 * Strictly resolve `source` inside `workspaceRoot`, rejecting path traversal (`..`),
 * drive-escape paths, and symlink/junction escapes (including non-existent targets
 * beneath symlinked/junctioned ancestor directories and dangling symlinks).
 */
export function resolveContainedPath(workspaceRoot, source) {
    const trimmed = source.trim();
    if (!trimmed || trimmed.includes('\0')) {
        throw new Error('gih_watch: source path must be a non-empty relative path');
    }
    const rootReal = fs.existsSync(workspaceRoot) ? fs.realpathSync(workspaceRoot) : path.resolve(workspaceRoot);
    const candidate = path.resolve(rootReal, trimmed);
    const rel = path.relative(rootReal, candidate);
    if (isOutsideRoot(rel)) {
        throw new Error(`gih_watch: path "${source}" escapes workspace root`);
    }
    // Check candidate itself via lstatSync to catch dangling symlinks as well as live symlinks
    let candidateLstat;
    try {
        candidateLstat = fs.lstatSync(candidate);
    }
    catch {
        candidateLstat = undefined;
    }
    if (candidateLstat) {
        if (candidateLstat.isSymbolicLink()) {
            let realTarget;
            try {
                realTarget = fs.realpathSync(candidate);
            }
            catch {
                // Dangling symlink: resolve readlink target relative to parent directory
                const linkTarget = fs.readlinkSync(candidate);
                const parentReal = fs.realpathSync(path.dirname(candidate));
                realTarget = path.resolve(parentReal, linkTarget);
            }
            const realRel = path.relative(rootReal, realTarget);
            if (isOutsideRoot(realRel)) {
                throw new Error(`gih_watch: symlink "${source}" escapes workspace root`);
            }
        }
        else if (fs.existsSync(candidate)) {
            const realCandidate = fs.realpathSync(candidate);
            const realRel = path.relative(rootReal, realCandidate);
            if (isOutsideRoot(realRel)) {
                throw new Error(`gih_watch: symlink "${source}" escapes workspace root`);
            }
        }
    }
    // Walk up to the nearest existing ancestor directory and verify its realpath stays inside rootReal
    // (catches non-existent files under a symlinked or Windows-junctioned directory).
    let ancestor = path.dirname(candidate);
    while (true) {
        if (fs.existsSync(ancestor)) {
            const ancestorReal = fs.realpathSync(ancestor);
            const ancRel = path.relative(rootReal, ancestorReal);
            if (isOutsideRoot(ancRel)) {
                throw new Error(`gih_watch: ancestor symlink/junction for "${source}" escapes workspace root`);
            }
            break;
        }
        const parent = path.dirname(ancestor);
        if (parent === ancestor)
            break;
        ancestor = parent;
    }
    return { absPath: candidate, relPath: rel.replace(/\\/g, '/') || '.' };
}
/** Compute a content-free structural fingerprint (short SHA-256 + byte & line count). */
export function fingerprintFile(absPath, relPath, maxBytes = DEFAULT_MAX_FILE_BYTES) {
    try {
        const st = fs.statSync(absPath);
        if (!st.isFile())
            return { relPath, exists: false };
        if (st.size > maxBytes) {
            const metaHash = createHash('sha256')
                .update(`oversized:${st.size}:${st.mtimeMs}`)
                .digest('hex')
                .slice(0, 8);
            return {
                relPath,
                exists: true,
                sha256: metaHash,
                bytes: st.size,
                mtimeMs: st.mtimeMs,
            };
        }
        const buf = fs.readFileSync(absPath);
        const sha256 = createHash('sha256').update(buf).digest('hex').slice(0, 8);
        let lines = 0;
        if (buf.length > 0) {
            lines = 1;
            for (let i = 0; i < buf.length; i++) {
                if (buf[i] === 0x0a)
                    lines += 1;
            }
            if (buf[buf.length - 1] === 0x0a)
                lines -= 1;
        }
        return {
            relPath,
            exists: true,
            sha256,
            bytes: st.size,
            lines,
            mtimeMs: st.mtimeMs,
        };
    }
    catch {
        return { relPath, exists: false };
    }
}
/** Convert a simple workspace glob pattern (`*`, `**`, `?`) into a bounded, ReDoS-safe RegExp. */
export function globToRegExp(pattern) {
    const trimmed = pattern.trim();
    if (!trimmed || trimmed.includes('\0')) {
        throw new Error('gih_watch: glob pattern must be non-empty');
    }
    if (trimmed.length > MAX_GLOB_PATTERN_LENGTH) {
        throw new Error(`gih_watch: glob pattern exceeds max length (${MAX_GLOB_PATTERN_LENGTH})`);
    }
    const norm = trimmed
        .replace(/\\/g, '/')
        .replace(/^(?:\.\/)+/, '')
        .replace(/\*{2,}/g, '**')
        .replace(/(?:\*\*\/)+/g, '**/');
    const globstarCount = norm.match(/\*\*/g)?.length ?? 0;
    if (globstarCount > MAX_GLOBSTAR_SEGMENTS) {
        throw new Error(`gih_watch: glob pattern has too many "**" segments (max ${MAX_GLOBSTAR_SEGMENTS})`);
    }
    let out = '^';
    let i = 0;
    while (i < norm.length) {
        const ch = norm[i];
        if (ch === '*' && norm[i + 1] === '*') {
            if (norm[i + 2] === '/') {
                out += '(?:[^/]+/)*';
                i += 3;
            }
            else {
                out += '.*';
                i += 2;
            }
        }
        else if (ch === '*') {
            out += '[^/]*';
            i += 1;
        }
        else if (ch === '?') {
            out += '[^/]';
            i += 1;
        }
        else if ('|\\{}()[]^$+?.'.includes(ch)) {
            out += `\\${ch}`;
            i += 1;
        }
        else {
            out += ch;
            i += 1;
        }
    }
    out += '$';
    return new RegExp(out);
}
/** Bounded workspace glob matcher (skips build/vcs dirs, rejects traversal, caps depth & visited entries). */
export function matchWorkspaceGlob(workspaceRoot, pattern, maxMatches = 64, options = {}) {
    const trimmed = pattern.trim();
    if (!trimmed ||
        trimmed.includes('\0') ||
        /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed) ||
        path.isAbsolute(trimmed) ||
        /^[A-Za-z]:/.test(trimmed)) {
        throw new Error(`gih_watch: glob pattern "${pattern}" must stay within workspace root`);
    }
    const rootReal = fs.existsSync(workspaceRoot) ? fs.realpathSync(workspaceRoot) : path.resolve(workspaceRoot);
    const re = globToRegExp(trimmed);
    const maxVisitedEntries = options.maxVisitedEntries ?? DEFAULT_MAX_VISITED_ENTRIES;
    const maxDepth = options.maxDepth ?? DEFAULT_MAX_WALK_DEPTH;
    const results = [];
    let visited = 0;
    function walk(dir, relBase, depth) {
        if (results.length >= maxMatches || visited >= maxVisitedEntries || depth > maxDepth)
            return;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
            if (results.length >= maxMatches || visited >= maxVisitedEntries)
                return;
            visited += 1;
            if (IGNORED_WALK_DIRS.has(ent.name))
                continue;
            if (ent.isSymbolicLink())
                continue;
            const full = path.join(dir, ent.name);
            const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
            if (ent.isDirectory()) {
                walk(full, rel, depth + 1);
            }
            else if (ent.isFile() && re.test(rel)) {
                results.push({ absPath: full, relPath: rel });
            }
        }
    }
    walk(rootReal, '', 0);
    return results;
}
/** Format one or more structural deltas into a terse, strictly content-free notification line. */
export function formatStructuralDeltas(deltas) {
    const lines = deltas.map((d) => {
        if (d.change === 'deleted') {
            return `[gih-watch] deleted: ${d.relPath} (prev_sha:${d.prevSha ?? 'none'})`;
        }
        if (d.change === 'created') {
            const linePart = d.nextLines !== undefined ? `, lines:${d.nextLines}` : '';
            return `[gih-watch] created: ${d.relPath} (sha:${d.nextSha ?? 'none'}${linePart})`;
        }
        const linePart = d.prevLines !== undefined && d.nextLines !== undefined
            ? `, lines:${d.prevLines}->${d.nextLines}${d.lineDelta !== undefined ? `, ${d.lineDelta >= 0 ? '+' : ''}${d.lineDelta}` : ''}`
            : '';
        return `[gih-watch] changed: ${d.relPath} (sha:${d.nextSha ?? 'none'}${linePart})`;
    });
    return lines.join('\n');
}
/** Per-agent registry of active file/glob structural watches. */
export class AgentWatchRegistry {
    watches = new Map();
    maxWatches;
    maxGlobMatches;
    counter = 0;
    constructor(maxWatches = 16, maxGlobMatches = 64) {
        this.maxWatches = maxWatches;
        this.maxGlobMatches = maxGlobMatches;
    }
    /** Number of active watches for this agent. */
    get size() {
        return this.watches.size;
    }
    /** Canonicalize a source path or glob pattern for consistent subscribe/unsubscribe matching. */
    static canonicalizeSource(source) {
        return source
            .trim()
            .replace(/\\/g, '/')
            .replace(/^(?:\.\/)+/, '')
            .replace(/\/+/g, '/');
    }
    static countExisting(files) {
        let count = 0;
        for (const fp of files.values()) {
            if (fp.exists)
                count += 1;
        }
        return count;
    }
    /** Subscribe to (or update) a workspace-contained file or glob watch. */
    subscribe(workspaceRoot, source, kind = 'file') {
        const normSource = kind === 'file'
            ? resolveContainedPath(workspaceRoot, source).relPath
            : AgentWatchRegistry.canonicalizeSource(source);
        // Reuse existing subscription for identical (kind, canonical source)
        for (const existing of this.watches.values()) {
            if (existing.kind === kind && existing.source === normSource && existing.workspaceRoot === workspaceRoot) {
                return {
                    watchId: existing.watchId,
                    kind: existing.kind,
                    matchedCount: AgentWatchRegistry.countExisting(existing.files),
                    source: existing.source,
                };
            }
        }
        if (this.watches.size >= this.maxWatches) {
            throw new Error(`gih_watch: watch limit (${this.maxWatches}) reached; unwatch unused sources first`);
        }
        const files = new Map();
        if (kind === 'file') {
            const { absPath, relPath } = resolveContainedPath(workspaceRoot, normSource);
            files.set(relPath, fingerprintFile(absPath, relPath));
        }
        else {
            const matched = matchWorkspaceGlob(workspaceRoot, normSource, this.maxGlobMatches);
            for (const item of matched) {
                files.set(item.relPath, fingerprintFile(item.absPath, item.relPath));
            }
        }
        this.counter += 1;
        const watchId = `w${this.counter}`;
        this.watches.set(watchId, {
            watchId,
            source: normSource,
            kind,
            workspaceRoot,
            files,
        });
        return {
            watchId,
            kind,
            matchedCount: AgentWatchRegistry.countExisting(files),
            source: normSource,
        };
    }
    /** Remove one watch by id, by source path/pattern, or clear all watches. */
    unsubscribe(query) {
        if (query.all) {
            const removed = [...this.watches.keys()];
            this.watches.clear();
            return removed;
        }
        const removed = [];
        if (query.watchId && this.watches.has(query.watchId)) {
            this.watches.delete(query.watchId);
            removed.push(query.watchId);
        }
        if (query.source) {
            const norm = AgentWatchRegistry.canonicalizeSource(query.source);
            for (const [id, sub] of this.watches.entries()) {
                if (sub.source === norm || AgentWatchRegistry.canonicalizeSource(sub.source) === norm) {
                    this.watches.delete(id);
                    removed.push(id);
                }
            }
        }
        return removed;
    }
    /**
     * Poll all active watches and return ONLY content-free structural deltas.
     * Returns an empty array when nothing changed (ensuring 0 idle tokens!).
     */
    pollChanges() {
        if (this.watches.size === 0)
            return [];
        const deltas = [];
        for (const sub of this.watches.values()) {
            const current = new Map();
            if (sub.kind === 'file') {
                try {
                    const { absPath, relPath } = resolveContainedPath(sub.workspaceRoot, sub.source);
                    current.set(relPath, fingerprintFile(absPath, relPath));
                }
                catch {
                    continue;
                }
            }
            else {
                try {
                    const matched = matchWorkspaceGlob(sub.workspaceRoot, sub.source, this.maxGlobMatches);
                    for (const item of matched) {
                        current.set(item.relPath, fingerprintFile(item.absPath, item.relPath));
                    }
                }
                catch {
                    continue;
                }
            }
            const allPaths = new Set([...sub.files.keys(), ...current.keys()]);
            for (const relPath of [...allPaths].sort()) {
                const prev = sub.files.get(relPath);
                const next = current.get(relPath);
                const prevExists = prev?.exists ?? false;
                const nextExists = next?.exists ?? false;
                if (!prevExists && nextExists && next) {
                    deltas.push({
                        watchId: sub.watchId,
                        relPath,
                        change: 'created',
                        nextSha: next.sha256,
                        nextLines: next.lines,
                    });
                }
                else if (prevExists && !nextExists && prev) {
                    deltas.push({
                        watchId: sub.watchId,
                        relPath,
                        change: 'deleted',
                        prevSha: prev.sha256,
                        prevLines: prev.lines,
                    });
                }
                else if (prevExists && nextExists && prev && next && prev.sha256 !== next.sha256) {
                    deltas.push({
                        watchId: sub.watchId,
                        relPath,
                        change: 'changed',
                        prevSha: prev.sha256,
                        nextSha: next.sha256,
                        prevLines: prev.lines,
                        nextLines: next.lines,
                        ...(prev.lines !== undefined && next.lines !== undefined
                            ? { lineDelta: next.lines - prev.lines }
                            : {}),
                    });
                }
            }
            // Advance baseline snapshot
            sub.files.clear();
            for (const [k, v] of current.entries()) {
                sub.files.set(k, v);
            }
        }
        return deltas;
    }
    /** Dispose all watches cleanly. */
    clear() {
        this.watches.clear();
    }
}

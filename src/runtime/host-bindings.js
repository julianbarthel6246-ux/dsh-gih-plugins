/**
 * Host Seam Detection, Conflict-Safe Tool Naming (P1), and 3-Layer Peer Plugin Interop
 * (GIH-DSH v3.4, W1 + 05 coexistence contract).
 *
 * Principles:
 * - Never call `ctx.tools.get/getAll` from inside `ctx.tools.include(...)` (avoids Cordis/DSH cycle errors).
 * - Snapshot occupied names in the current scope BEFORE mounting `include`.
 * - Rewrite ONLY GIH's own orientation notes & bundled skill bodies when entries are renamed/withdrawn.
 * - Peer metadata (`gih.peer.v1`) is strictly descriptive: `grantsPermissions` is always false,
 *   and effects/egress/cost claims remain labeled as `claimed` (never verified execution authority).
 */

import { createRequire } from 'node:module';
import { ALL_META_TOOLS } from '../work-mode.js';

export const PEER_EXTENSION_VERSION = 'gih.peer.v1';

const LOGICAL_META_RE = new RegExp(`\\b(${ALL_META_TOOLS.join('|')})\\b`, 'g');
const PEER_OWNERSHIP_VALUES = new Set(['discoverer', 'executor', 'verifier', 'advisor', 'observer', 'other']);
const PEER_EGRESS_VALUES = new Set(['none', 'local', 'network', 'unknown']);

const peerMetadataHosts = new WeakMap();

function hostKeyOf(ctx) {
  let f = ctx?.fiber;
  while (f && Object.hasOwn(f, 'parent') && f.parent?.fiber && f.parent.fiber !== f) {
    f = f.parent.fiber;
  }
  return f ?? ctx;
}

export function attachPeerMetadataHost(ctx, host) {
  const root = hostKeyOf(ctx);
  if (!root || typeof root !== 'object') return () => {};
  peerMetadataHosts.set(root, host);
  return () => {
    if (peerMetadataHosts.get(root) === host) peerMetadataHosts.delete(root);
  };
}

/**
 * Optional Layer-3 read-only peer metadata registration API.
 * Allows specialist plugins to declare what they offer/require/own without GIH wrapping or controlling them.
 */
export function registerPeerMetadataAdapter(ctx, descriptor) {
  const host = peerMetadataHosts.get(hostKeyOf(ctx));
  if (!host) {
    return {
      ok: false,
      code: 'GIH_PEER_HOST_UNAVAILABLE',
      error: 'No GIH-DSH peer metadata host attached to this Cordis context.',
    };
  }
  return host.register(descriptor);
}

/**
 * Validate and normalize a `gih.peer.v1` descriptor (`contracts/peer.example.json`).
 * Never grants permissions or upgrades claims to verified facts.
 */
export function parsePeerMetadata(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_PEER_METADATA', error: 'Peer metadata must be a plain object.' };
  }
  if (raw.extension !== PEER_EXTENSION_VERSION) {
    return {
      ok: false,
      code: 'UNSUPPORTED_PEER_EXTENSION',
      error: `Expected extension '${PEER_EXTENSION_VERSION}', got '${String(raw.extension)}'.`,
    };
  }
  const provider = typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim().slice(0, 80) : null;
  const tool = typeof raw.tool === 'string' && raw.tool.trim() ? raw.tool.trim().slice(0, 80) : null;
  if (!provider || !tool) {
    return { ok: false, code: 'MISSING_PEER_IDENTITY', error: 'Peer metadata requires non-empty provider and tool.' };
  }
  const strArray = (val, max = 16) =>
    Array.isArray(val)
      ? [...new Set(val.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 64)))].slice(0, max)
      : [];

  const ownership =
    typeof raw.ownership === 'string' && PEER_OWNERSHIP_VALUES.has(raw.ownership) ? raw.ownership : 'other';
  const egressClaimed =
    typeof raw.egressClaimed === 'string' && PEER_EGRESS_VALUES.has(raw.egressClaimed) ? raw.egressClaimed : 'unknown';
  const costClaimed =
    typeof raw.costClaimed === 'string' && raw.costClaimed.trim() ? raw.costClaimed.trim().slice(0, 48) : 'unknown';

  const resultContract =
    raw.resultContract && typeof raw.resultContract === 'object' && !Array.isArray(raw.resultContract)
      ? {
          artifact: typeof raw.resultContract.artifact === 'string' ? raw.resultContract.artifact.slice(0, 64) : null,
          criterion: typeof raw.resultContract.criterion === 'string' ? raw.resultContract.criterion.slice(0, 64) : null,
          outcome: strArray(raw.resultContract.outcome, 8),
          measurement:
            typeof raw.resultContract.measurement === 'string' ? raw.resultContract.measurement.slice(0, 64) : null,
        }
      : null;

  return {
    ok: true,
    metadata: Object.freeze({
      extension: PEER_EXTENSION_VERSION,
      provider,
      tool,
      offers: Object.freeze(strArray(raw.offers)),
      requires: Object.freeze(strArray(raw.requires)),
      effectsClaimed: Object.freeze(strArray(raw.effectsClaimed)),
      egressClaimed,
      costClaimed,
      claimStatus: 'claimed_unverified',
      resultContract: resultContract ? Object.freeze(resultContract) : null,
      ownership,
      grantsPermissions: false,
    }),
  };
}

/**
 * Resolve GIH logical <-> public tool names against pre-existing tools in the current scope.
 * MUST be called OUTSIDE `ctx.tools.include(...)`.
 */
export function buildToolNameMap({
  logicalNames = ALL_META_TOOLS,
  occupiedNames = new Set(),
  toolNaming = 'auto',
} = {}) {
  const occupied = occupiedNames instanceof Set ? occupiedNames : new Set(occupiedNames ?? []);
  const logicalToPublic = new Map();
  const publicToLogical = new Map();
  const renamed = [];
  const withdrawn = [];
  const degradedEntries = [];

  const naming = toolNaming === 'prefixed' ? 'prefixed' : 'auto';

  for (const logical of logicalNames) {
    const prefixed = `gih_${logical}`;
    if (naming === 'prefixed') {
      if (!occupied.has(prefixed) && !publicToLogical.has(prefixed)) {
        logicalToPublic.set(logical, prefixed);
        publicToLogical.set(prefixed, logical);
        renamed.push({ logical, publicName: prefixed, reason: 'policy_prefixed' });
      } else {
        logicalToPublic.set(logical, null);
        withdrawn.push(logical);
        degradedEntries.push({ logical, reason: 'prefixed_name_occupied', attempted: prefixed });
      }
      continue;
    }

    // auto mode: keep canonical name unless already occupied in current scope
    if (!occupied.has(logical) && !publicToLogical.has(logical)) {
      logicalToPublic.set(logical, logical);
      publicToLogical.set(logical, logical);
    } else if (!occupied.has(prefixed) && !publicToLogical.has(prefixed)) {
      logicalToPublic.set(logical, prefixed);
      publicToLogical.set(prefixed, logical);
      renamed.push({ logical, publicName: prefixed, reason: 'peer_conflict_auto_prefixed' });
    } else {
      logicalToPublic.set(logical, null);
      withdrawn.push(logical);
      degradedEntries.push({ logical, reason: 'canonical_and_prefixed_occupied', attempted: [logical, prefixed] });
    }
  }

  return {
    toolNaming: naming,
    logicalToPublic,
    publicToLogical,
    renamed,
    withdrawn,
    degradedEntries,
    hasConflicts: renamed.length > 0 || withdrawn.length > 0,
    publicName(logical) {
      return logicalToPublic.get(logical) ?? null;
    },
    logicalName(pub) {
      return publicToLogical.get(pub) ?? null;
    },
    isRenamed(logical) {
      const pub = logicalToPublic.get(logical);
      return Boolean(pub && pub !== logical);
    },
    isWithdrawn(logical) {
      return logicalToPublic.get(logical) === null;
    },
    rewriteGihTemplate(text) {
      if (typeof text !== 'string' || !text) return text;
      if (renamed.length === 0 && withdrawn.length === 0) return text;
      return text.replace(LOGICAL_META_RE, (match) => {
        const mapped = logicalToPublic.get(match);
        if (mapped === null) {
          return '（当前不可用）';
        }
        return mapped ?? match;
      });
    },
    toSummary() {
      return {
        toolNaming: naming,
        renamed: renamed.map((r) => ({ ...r })),
        withdrawn: [...withdrawn],
        degradedEntries: degradedEntries.map((d) => ({ ...d })),
      };
    },
  };
}

/**
 * Detect whether a tool definition is a DSH native subagent delegation tool
 * (supports renamed subagent tools such as `delegate_probe`).
 */
export function isNativeSubagentTool(def, name = def?.name) {
  if (!def && !name) return false;
  if (def?.guidance?.order === 'TOOL_SUBAGENT') return true;
  if (name === 'subagent' || name === 'subagent_fork') return true;
  return false;
}

/**
 * Classify a tool definition as one of DSH's native filesystem mutation tools.
 * Returns `'write' | 'edit' | 'apply_patch' | null`.
 */
export function classifyNativeFsMutationTool(def, name = def?.name) {
  if (!name && !def) return null;
  const order = def?.guidance?.order;
  if (order === 'TOOL_WRITE') return 'write';
  if (order === 'TOOL_EDIT') return 'edit';
  if (order === 'TOOL_APPLY_PATCH') return 'apply_patch';

  const params = def?.parameters && typeof def.parameters === 'object' ? def.parameters : null;
  const props = params?.properties && typeof params.properties === 'object' ? params.properties : params;
  if (name === 'write' && (!props || ('file_path' in props && 'content' in props))) return 'write';
  if (name === 'edit' && (!props || ('file_path' in props && 'old_string' in props && 'new_string' in props))) return 'edit';
  if (name === 'apply_patch' && (!props || 'input' in props)) return 'apply_patch';
  return null;
}

/**
 * Classify host runtime seam availability for status reporting and graceful degradation.
 * Status values: `'available' | 'covered' | 'degraded' | 'unavailable'`.
 */
export function probeHostRuntimeCapabilities(ctx, agent = null, { effectiveMode = 'observe', hostVersion = null } = {}) {
  const getSvc = (n) => (typeof ctx?.get === 'function' ? ctx.get(n) : ctx?.[n]);
  const tools = getSvc('tools');
  const subagents = getSvc('subagents');
  const fsSvc = getSvc('fs');
  const systemPrompt = getSvc('systemPrompt');
  const commands = getSvc('commands');
  const compaction = getSvc('compaction');
  const tokenMeter = getSvc('tokenMeter');
  const storageSvc = getSvc('storage');
  const storageDomain = storageSvc?.domain ?? getSvc('storageDomain') ?? null;
  const mcpManager = getSvc('mcpManager');
  const agentTeams = getSvc('agentTeams');
  const sessionQuery = getSvc('sessionQuery');
  const workingDirectory = getSvc('workingDirectory');

  const canGuardTools = typeof tools?.guard === 'function' && typeof ctx?.on === 'function';
  const hasFsResolve = typeof fsSvc?.resolve === 'function';
  const hasSubagentsEvents = typeof subagents?.rootOf === 'function' || typeof ctx?.on === 'function';
  const hasDynamicContext = typeof systemPrompt?.context === 'function';
  const hasCommands = typeof commands?.register === 'function';
  const hasCompaction = typeof compaction?.compactNow === 'function';
  const hasTokenMeter = typeof tokenMeter?.contextPressure === 'function';
  const hasStorageDomain = typeof storageDomain?.open === 'function';

  let mcpServers = [];
  if (typeof mcpManager?.list === 'function') {
    try {
      const list = mcpManager.list();
      if (Array.isArray(list)) {
        mcpServers = list.map((s) => ({
          name: typeof s?.name === 'string' ? s.name : 'unknown',
          state: typeof s?.status?.state === 'string' ? s.status.state : 'unknown',
        }));
      }
    } catch {
      mcpServers = [];
    }
  }

  let teamEnabled = false;
  if (agent && typeof agentTeams?.isEnabled === 'function') {
    try {
      teamEnabled = agentTeams.isEnabled(agent) === true;
    } catch {
      teamEnabled = false;
    }
  }

  const coverageFor = (hasSeam, coveredWhenProtect = true) => {
    if (!hasSeam) return 'unavailable';
    if (effectiveMode === 'protect' && coveredWhenProtect) return 'covered';
    return 'available';
  };

  return {
    hostVersion: hostVersion ?? null,
    seams: {
      toolsPipeline: canGuardTools ? 'available' : 'unavailable',
      subagents: hasSubagentsEvents ? (effectiveMode === 'protect' ? 'covered' : 'available') : 'unavailable',
      fsResolve: hasFsResolve ? 'available' : fsSvc ? 'degraded' : 'unavailable',
      systemPromptContext: hasDynamicContext ? 'available' : 'unavailable',
      commands: hasCommands ? 'available' : 'unavailable',
      compaction: hasCompaction ? 'available' : 'unavailable',
      tokenMeter: hasTokenMeter ? 'available' : 'unavailable',
      storageDomain: hasStorageDomain ? 'available' : 'unavailable',
      mcpManager: mcpManager ? 'available' : 'unavailable',
      agentTeams: teamEnabled ? 'available' : agentTeams ? 'degraded' : 'unavailable',
      sessionQuery: sessionQuery ? 'available' : 'unavailable',
      workingDirectory: workingDirectory ? 'available' : 'unavailable',
    },
    coverage: {
      write: coverageFor(canGuardTools && hasFsResolve) === 'covered' ? 'operation' : (canGuardTools ? 'path_lexical_only' : 'not_covered'),
      edit: coverageFor(canGuardTools && hasFsResolve) === 'covered' ? 'operation' : (canGuardTools ? 'path_lexical_only' : 'not_covered'),
      apply_patch: coverageFor(canGuardTools && hasFsResolve) === 'covered' ? 'operation' : (canGuardTools ? 'path_lexical_only' : 'not_covered'),
      subagent: canGuardTools ? 'in_process' : 'not_covered',
      shell: 'not_covered',
      remote: 'not_covered',
    },
    mcpServers,
    teamEnabled,
  };
}

/**
 * Snapshot read-only host tool names safely BEFORE calling `ctx.tools.include(...)`.
 */
export function snapshotScopeToolNames(ctx, scope = undefined) {
  const names = new Set();
  const toolsSvc = typeof ctx?.get === 'function' ? ctx.get('tools') : ctx?.tools;
  if (!toolsSvc || typeof toolsSvc.getAll !== 'function') return names;
  try {
    const list = toolsSvc.getAll(scope);
    if (Array.isArray(list)) {
      for (const def of list) {
        if (def && typeof def.name === 'string' && def.name) names.add(def.name);
      }
    }
  } catch {
    // Ignore composition errors during best-effort pre-mount snapshot.
  }
  return names;
}

/**
 * Read optional host `@deepseek-ai/dsh` version if discoverable without side effects.
 */
export function detectHostVersion(ctx) {
  const getSvc = (n) => (typeof ctx?.get === 'function' ? ctx.get(n) : ctx?.[n]);
  const envVer = getSvc('hostEnvironment')?.version ?? getSvc('appInfo')?.version;
  if (typeof envVer === 'string' && envVer.trim()) return envVer.trim();
  try {
    const req = createRequire(import.meta.url);
    const pkg = req('@deepseek-ai/dsh-tools/package.json');
    if (typeof pkg?.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    // Host package.json not resolvable via node module resolution.
  }
  return null;
}

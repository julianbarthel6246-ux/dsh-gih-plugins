import { canonicalize } from './canonicalize.js';
/**
 * Unified Open Capability Registry (GIH-DSH v3.1).
 * Implements 10-state capability lifecycle separation:
 *   discovered_catalog_only | declared | installed | configured | connected |
 *   verified | active | degraded | suspended | withdrawn
 * Never conflates catalog references with connected/executable tools.
 * Computes canonical SHA-256 contract hashes to detect unexpected schema/description drift.
 */

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const CAPABILITY_LIFECYCLE_STATES = Object.freeze([
  'discovered_catalog_only',
  'declared',
  'installed',
  'configured',
  'connected',
  'verified',
  'active',
  'degraded',
  'suspended',
  'withdrawn',
]);

export function computeContractHash(entry) {
  const canonical = JSON.stringify(
    canonicalize({
      id: entry.id,
      version: entry.version ?? 'unknown',
      source: entry.source ?? '',
      binding: entry.binding ?? null,
      trust_tier: entry.trust_tier ?? null,
      side_effects: entry.side_effects ?? null,
      outputSchemaKnown: entry.outputSchemaKnown ?? null,
      interface: entry.interface ?? {},
      runtimeConstraints: entry.runtimeConstraints ?? [],
      description: entry.purpose ?? '',
      applicability: entry.applicability ?? '',
      limitations: entry.limitations ?? '',
      permissions: [...(entry.permissions ?? [])].sort(),
      dependencies: [...(entry.dependencies ?? [])].sort(),
    })
  );
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function deriveLifecycleState(entry) {
  if (entry.lifecycle_state && CAPABILITY_LIFECYCLE_STATES.includes(entry.lifecycle_state)) {
    return entry.lifecycle_state;
  }
  const s = entry.state ?? {};
  if (entry.binding === 'reference' || !s.installed) return 'discovered_catalog_only';
  if (s.enabled === false) return 'suspended';
  if (s.visible && s.authorized !== false) return 'active';
  // Authorization alone is not a successful execution or a verification.
  if (s.authorized === true) return 'configured';
  if (s.enabled) return 'configured';
  return 'installed';
}

export class CapabilityRegistry {
  constructor({ lazyCatalogPath = null } = {}) {
    this._lazyCatalogPath = lazyCatalogPath;
    this._catalogLoaded = false;
    this.entries = new Map();
    this.hashes = new Map();
    this.listeners = new Set();
    this.shadowedReferences = new Map();
    this.withdrawnIds = new Set();
    this.catalogRevision = 0;
  }

  ensureCatalogLoaded() {
    if (!this._catalogLoaded && this._lazyCatalogPath) {
      this.loadCatalogFile(this._lazyCatalogPath);
    }
    return this._catalogLoaded;
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify(reason = 'catalog') {
    if (reason === 'catalog') this.catalogRevision += 1;
    for (const fn of this.listeners) fn(reason);
  }

  loadCatalogFile(filePath) {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.entries;
    const catalogIds = new Set(list.map((e) => e.id));
    const ids = new Set();
    const prepared = [];
    for (const item of list) {
      if (ids.has(item.id)) throw new Error(`Duplicate catalog id: ${item.id}`);
      ids.add(item.id);
      if (this.entries.has(item.id)) continue; // Live tool already registered before lazy catalog load
      prepared.push(
        this._normalizeEntry({
          ...item,
          binding: 'reference',
          lifecycle_state: 'discovered_catalog_only',
          dependencies: (item.dependencies ?? []).filter((id) => catalogIds.has(id)),
          externalRequirements: (item.dependencies ?? []).filter((id) => !catalogIds.has(id)),
          state: { registered: true, installed: false, enabled: false, visible: false, authorized: false },
        })
      );
    }
    for (const normalized of prepared) {
      this._commitEntry(normalized);
    }
    this._lazyCatalogPath = filePath;
    this._catalogLoaded = true;
    if (prepared.length > 0) this._notify('catalog');
    return prepared.length;
  }

  _normalizeEntry(entry) {
    if (!entry?.id || !entry?.name) {
      throw new Error('Capability entry must include id and name');
    }
    const kind = entry.kind ?? 'custom';
    const trustTier = entry.trust_tier ?? 'T3-untrusted';
    const state = entry.state ?? {};

    const normalized = {
      ...entry,
      version: entry.version ?? 'unknown',
      domain: entry.domain ?? '基础操作',
      source: entry.source ?? 'local',
      purpose: entry.purpose ?? '',
      applicability: entry.applicability ?? '',
      limitations: entry.limitations ?? '',
      alternatives: entry.alternatives ?? [],
      dependencies: entry.dependencies ?? [],
      permissions: entry.permissions ?? [],
      install_hint: entry.install_hint ?? '',
      interface: entry.interface ?? { inputs: {}, outputs: {} },
      outputSchemaKnown:
        entry.outputSchemaKnown !== undefined
          ? Boolean(entry.outputSchemaKnown)
          : Boolean(entry.interface?.outputs && Object.keys(entry.interface.outputs).length > 0),
      runtimeConstraints: Array.isArray(entry.runtimeConstraints) ? [...entry.runtimeConstraints] : [],
      examples: Array.isArray(entry.examples) ? entry.examples : [],
      counterexamples: Array.isArray(entry.counterexamples) ? entry.counterexamples : [],
      side_effects: entry.side_effects ?? 'unknown',
      kind,
      trust_tier: trustTier,
      state: {
        registered: state.registered ?? true,
        installed: state.installed ?? false,
        enabled: state.enabled ?? false,
        visible: state.visible ?? false,
        authorized: state.authorized ?? false,
      },
    };
    normalized.lifecycle_state = deriveLifecycleState(normalized);
    return normalized;
  }

  _commitEntry(normalized) {
    const hash = computeContractHash(normalized);
    const prevHash = this.hashes.get(normalized.id);
    normalized.contract_hash = hash;
    normalized.hash_drifted = prevHash !== undefined && prevHash !== hash;
    normalized.lifecycle_state = deriveLifecycleState(normalized);
    this.entries.set(normalized.id, normalized);
    this.hashes.set(normalized.id, hash);
    this.withdrawnIds.delete(normalized.id);
    return normalized;
  }

  syncHost(definitions) {
    const visible = new Map(definitions.map((d) => [d.name, d]));
    let changed = false;
    for (const [id, previous] of this.entries) {
      if (previous.binding === 'native' && !visible.has(id)) {
        this.entries.delete(id);
        this.hashes.delete(id);
        this.withdrawnIds.add(id);
        const reference = this.shadowedReferences.get(id);
        if (reference) {
          this.shadowedReferences.delete(id);
          this._commitEntry(reference);
        }
        changed = true;
      }
    }
    for (const [id, tool] of visible) {
      const old = this.entries.get(id);
      if (old?.binding === 'reference') this.shadowedReferences.set(id, old);
      else if (old && old.binding !== 'native') continue;
      const hasOutputSchema = Boolean(tool.output?.schema && typeof tool.output.schema === 'object');
      const peerMeta = tool?.metadata?.gihPeer ?? tool?.['gih.peer.v1'] ?? null;
      const entry = this._normalizeEntry({
        id,
        name: id,
        source: peerMeta?.provider ? `DSH peer (${peerMeta.provider})` : 'DSH scoped tool',
        kind: peerMeta ? 'peer-tool' : 'host-tool',
        binding: 'native',
        lifecycle_state: 'active',
        domain: '宿主工具',
        purpose: tool.description,
        trust_tier: 'host-policy',
        ...(peerMeta ? { peerMetadata: peerMeta } : {}),
        interface: {
          inputs: tool.parameters ?? null,
          outputs: hasOutputSchema ? tool.output.schema : null,
        },
        outputSchemaKnown: hasOutputSchema,
        side_effects: 'unknown',
        limitations: hasOutputSchema
          ? '宿主已公开声明，调用时仍受 DSH 本步可见性、权限与审批约束。'
          : '宿主已公开声明，未声明输出契约（outputSchema 未知），调用时仍受 DSH 本步可见性、权限与审批约束。',
        state: { installed: true, enabled: true, visible: true },
      });
      const baseHash = computeContractHash(entry);
      entry.version = 'host-' + baseHash;
      const nextHash = computeContractHash(entry);
      if (old?.contract_hash === nextHash) continue;
      entry.state.authorized = null;
      this._commitEntry(entry);
      changed = true;
    }
    if (changed) this._notify('catalog');
  }

  register(entry) {
    const normalized = this._commitEntry(this._normalizeEntry(entry));
    this._notify('catalog');
    return normalized;
  }

  unregister(id) {
    this.hashes.delete(id);
    const existed = this.entries.delete(id);
    if (existed) {
      this.withdrawnIds.add(id);
      this._notify('catalog');
    }
    return existed;
  }

  setLifecycleState(id, lifecycleState) {
    if (!CAPABILITY_LIFECYCLE_STATES.includes(lifecycleState)) {
      throw new Error(`Invalid capability lifecycle state '${lifecycleState}'`);
    }
    const item = this.entries.get(id);
    if (!item) return null;
    item.lifecycle_state = lifecycleState;
    if (lifecycleState === 'withdrawn' || lifecycleState === 'suspended') {
      item.state = { ...item.state, enabled: false, visible: false };
    }
    this._notify('state');
    return item;
  }

  get(id) {
    if (!this.entries.has(id) && !this._catalogLoaded && this._lazyCatalogPath) {
      this.ensureCatalogLoaded();
    }
    return this.entries.get(id);
  }

  list({ domain, kind, lifecycleState = null, installedOnly = false, authorizedOnly = false } = {}) {
    if (!installedOnly) this.ensureCatalogLoaded();
    const out = [];
    for (const item of this.entries.values()) {
      if (domain && item.domain !== domain) continue;
      if (kind && item.kind !== kind) continue;
      if (lifecycleState && item.lifecycle_state !== lifecycleState) continue;
      if (installedOnly && !item.state.installed) continue;
      if (authorizedOnly && !item.state.authorized) continue;
      out.push(item);
    }
    return out;
  }

  setState(id, patch) {
    const item = this.entries.get(id);
    if (!item) return null;
    item.state = { ...item.state, ...patch };
    if (item.lifecycle_state !== 'degraded' || patch.lifecycle_state !== undefined) {
      item.lifecycle_state = deriveLifecycleState({ ...item, lifecycle_state: patch.lifecycle_state });
    }
    this._notify('state');
    return item;
  }

  getDomainsSummary() {
    this.ensureCatalogLoaded();
    const counts = new Map();
    for (const item of this.entries.values()) {
      counts.set(item.domain, (counts.get(item.domain) ?? 0) + 1);
    }
    return [...counts]
      .map(([domain, count]) => ({ domain, count }))
      .sort((a, b) => a.domain.localeCompare(b.domain, 'zh-CN'));
  }
}

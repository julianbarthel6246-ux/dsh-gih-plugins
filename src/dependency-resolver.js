/**
 * Capability Dependency Resolver (Zero-Dependency ESM).
 * Resolves recursive capability dependency DAGs with cycle protection,
 * checks runtime readiness (installation, enablement, auth, env vars, binaries, deps),
 * ranks fallback alternatives, and builds ordered activation plans.
 */

const TRUST_RANK = {
  'T0-core': 4,
  'T1-verified-plugin': 3,
  'T2-community': 2,
  'T3-ephemeral': 2,
  'T3-untrusted': 1,
};

function canonicalCycleKey(cycle) {
  const ring = cycle.slice(0, -1);
  if (ring.length === 0) return '';
  let minIdx = 0;
  for (let i = 1; i < ring.length; i++) {
    if (ring[i] < ring[minIdx]) minIdx = i;
  }
  return [...ring.slice(minIdx), ...ring.slice(0, minIdx)].join('->');
}

export class DependencyResolver {
  constructor({ registry } = {}) {
    if (!registry) {
      throw new Error('DependencyResolver requires a { registry } instance.');
    }
    this.registry = registry;
  }

  /**
   * Recursively resolve all dependencies for a capability ID with cycle detection.
   * Returned `order` lists dependencies before dependents (post-order DFS).
   */
  resolveDependencies(capabilityId) {
    if (!this.registry.get(capabilityId)) {
      return {
        capabilityId,
        found: false,
        order: [],
        missing: [capabilityId],
        cycles: [],
        graph: {},
      };
    }

    const visited = new Set();
    const inStack = new Set();
    const stack = [];
    const order = [];
    const missing = new Set();
    const cycles = [];
    const graph = Object.create(null);

    const visit = (id) => {
      if (inStack.has(id)) {
        cycles.push([...stack.slice(stack.indexOf(id)), id]);
        return;
      }
      if (visited.has(id)) return;

      const cap = this.registry.get(id);
      if (!cap) {
        missing.add(id);
        return;
      }

      visited.add(id);
      inStack.add(id);
      stack.push(id);

      const deps = cap.dependencies ?? [];
      graph[id] = [...deps];
      for (const depId of deps) visit(depId);

      stack.pop();
      inStack.delete(id);
      order.push(id);
    };

    visit(capabilityId);

    return {
      capabilityId,
      found: true,
      order,
      missing: [...missing],
      cycles,
      graph,
    };
  }

  /**
   * Check whether a capability is ready to execute under the provided environment context.
   */
  checkReadiness(capabilityId, { env = process.env, availableBinaries = null } = {}) {
    const cap = this.registry.get(capabilityId);
    if (!cap) {
      return {
        capabilityId,
        found: false,
        ready: false,
        checks: {
          installed: false,
          enabled: false,
          authorized: false,
          env: false,
          binaries: false,
          dependencies: false,
        },
        missingEnv: [],
        missingBinaries: [],
        missingDependencies: [capabilityId],
        install_hint: '',
      };
    }

    const { installed, enabled, authorized } = cap.state;
    const missingEnv = (cap.requiredEnv ?? []).filter((key) => !env[key]);
    const binSet = availableBinaries ? new Set(availableBinaries) : null;
    const missingBinaries = binSet
      ? (cap.requiredBinaries ?? []).filter((bin) => !binSet.has(bin))
      : [];

    const depResolution = this.resolveDependencies(capabilityId);
    const unreadyDeps = depResolution.order.filter((id) => {
      if (id === capabilityId) return false;
      const dep = this.registry.get(id);
      return !dep || !dep.state.installed || !dep.state.enabled || !dep.state.authorized;
    });
    const missingDependencies = [...new Set([...depResolution.missing, ...unreadyDeps])];

    const checks = {
      installed,
      enabled,
      authorized,
      env: missingEnv.length === 0,
      binaries: missingBinaries.length === 0,
      dependencies: missingDependencies.length === 0 && depResolution.cycles.length === 0,
    };

    const ready =
      checks.installed === true &&
      checks.enabled === true &&
      checks.authorized === true &&
      checks.env &&
      checks.binaries &&
      checks.dependencies;

    return {
      capabilityId,
      found: true,
      ready,
      checks,
      missingEnv,
      missingBinaries,
      missingDependencies,
      install_hint: cap.install_hint,
    };
  }

  /**
   * Suggest ranked fallback capabilities from the registry.
   */
  suggestAlternatives(capabilityId, context = {}) {
    const cap = this.registry.get(capabilityId);
    const domain = cap?.domain || context.domain || null;
    const candidates = new Map();

    for (const altId of cap?.alternatives ?? []) {
      if (altId === capabilityId) continue;
      const alt = this.registry.get(altId);
      if (alt) candidates.set(alt.id, { cap: alt, explicit: true });
    }

    if (domain) {
      for (const item of this.registry.list({ domain })) {
        if (item.id === capabilityId || candidates.has(item.id)) continue;
        candidates.set(item.id, { cap: item, explicit: false });
      }
    }

    const ranked = [...candidates.values()].map(({ cap: candidate, explicit }) => {
      const readiness = this.checkReadiness(candidate.id, context);
      const score =
        (readiness.ready ? 100 : 0) +
        (explicit ? 40 : 0) +
        (candidate.state.installed ? 20 : 0) +
        (candidate.state.authorized ? 10 : 0) +
        (TRUST_RANK[candidate.trust_tier] ?? 0);

      return {
        id: candidate.id,
        name: candidate.name,
        domain: candidate.domain,
        kind: candidate.kind,
        explicit,
        ready: readiness.ready,
        installed: candidate.state.installed,
        authorized: candidate.state.authorized,
        trust_tier: candidate.trust_tier,
        score,
        install_hint: candidate.install_hint,
      };
    });

    return ranked.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /**
   * Compute an ordered activation plan across multiple requested capabilities,
   * aggregating missing prerequisites, installs, enablements, authorizations, env vars, and binaries.
   */
  planActivation(capabilityIds = [], context = {}) {
    if (!Array.isArray(capabilityIds)) {
      throw new TypeError('DependencyResolver.planActivation requires an array of capability IDs.');
    }
    const order = [];
    const seen = new Set();
    const missingCapabilities = new Set();
    const seenCycles = new Set();
    const cycles = [];

    for (const id of capabilityIds) {
      const resolved = this.resolveDependencies(id);
      for (const m of resolved.missing) missingCapabilities.add(m);
      for (const c of resolved.cycles) {
        const key = canonicalCycleKey(c);
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          cycles.push(c);
        }
      }
      for (const depId of resolved.order) {
        if (!seen.has(depId)) {
          seen.add(depId);
          order.push(depId);
        }
      }
    }

    const ready = [];
    const toInstall = [];
    const toEnable = [];
    const toAuthorize = [];
    const missingEnv = new Set();
    const missingBinaries = new Set();
    const steps = [];

    for (const id of order) {
      const r = this.checkReadiness(id, context);
      if (r.ready) {
        ready.push(id);
      } else {
        if (!r.checks.installed) toInstall.push(id);
        if (!r.checks.enabled) toEnable.push(id);
        if (!r.checks.authorized) toAuthorize.push(id);
        for (const k of r.missingEnv) missingEnv.add(k);
        for (const b of r.missingBinaries) missingBinaries.add(b);
      }
      steps.push({
        id,
        ready: r.ready,
        checks: r.checks,
        externalRequirementsUnverified: this.registry.get(id)?.externalRequirements ?? [],
        missingEnv: r.missingEnv,
        missingBinaries: r.missingBinaries,
        install_hint: r.install_hint,
      });
    }

    const canActivateAll =
      order.length > 0 && missingCapabilities.size === 0 &&
      cycles.length === 0 &&
      toInstall.length === 0 &&
      toEnable.length === 0 &&
      ready.length === order.length && toAuthorize.length === 0 &&
      missingEnv.size === 0 &&
      missingBinaries.size === 0;

    return {
      requested: [...capabilityIds],
      order,
      canActivateAll,
      ready,
      missingCapabilities: [...missingCapabilities],
      toInstall,
      toEnable,
      toAuthorize,
      missingEnv: [...missingEnv],
      missingBinaries: [...missingBinaries],
      cycles,
      steps,
    };
  }
}

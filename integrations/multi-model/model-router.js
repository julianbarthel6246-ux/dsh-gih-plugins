/**
 * Multi-Model Router compatible with DSH's `@deepseek-ai/dsh-llm-pi-ai` abstraction.
 * Routes tasks by capability profile, enforces cost/latency/context-window constraints,
 * builds fallback chains, and selects distinct-family cross-verification pairs.
 */

import { readFileSync } from 'node:fs';

export const CAPABILITY_PROFILES = [
  'reasoning',
  'coding',
  'fast',
  'vision',
  'long-context',
  'verification',
  'local-offline',
];

const LATENCY_RANK = {
  ultra_low: 1,
  fast: 2,
  low: 2,
  medium: 3,
  high: 4,
  slow: 4,
};

const COST_TIER_MAP = { 'free-local': 0, low: 0.001, medium: 0.005, high: 0.015 };
const LATENCY_MS_MAP = { ultra_low: 350, fast: 600, low: 650, medium: 1500, high: 2200, slow: 3500 };

const byScoreThenId = (a, b) =>
  b.score - a.score || (a.model.id < b.model.id ? -1 : a.model.id > b.model.id ? 1 : 0);

const PROFILE_SCORERS = {
  fast: (m, cost, _ctx, lat) =>
    (3000 - Math.min(lat, 3000)) / 30 + (0.02 - Math.min(cost, 0.02)) * 1000,
  'long-context': (_m, cost, ctx) =>
    Math.min(ctx / 10000, 120) + (0.02 - Math.min(cost, 0.02)) * 200,
  'local-offline': (m, _cost, ctx) =>
    (m.local ? 100 : -100) + Math.min(ctx / 1000, 120),
  vision: (m, cost, ctx) =>
    (m.supportsVision ? 50 : -100) +
    Math.min(ctx / 20000, 40) +
    (0.02 - Math.min(cost, 0.02)) * 400,
  coding: (m, cost, ctx, lat) =>
    (m.capabilities.includes('coding') ? 30 : 0) +
    (m.capabilities.includes('reasoning') ? 15 : 0) +
    Math.min(ctx / 25000, 30) +
    (0.025 - Math.min(cost, 0.025)) * 600 +
    (3000 - Math.min(lat, 3000)) / 200,
  reasoning: (m, cost, ctx, lat) =>
    (m.capabilities.includes('reasoning') ? 30 : 0) +
    (m.capabilities.includes('verification') ? 15 : 0) +
    Math.min(ctx / 25000, 30) +
    (0.025 - Math.min(cost, 0.025)) * 600 +
    (3000 - Math.min(lat, 3000)) / 200,
  verification: (m, cost, ctx, lat) =>
    (m.capabilities.includes('verification') ? 30 : 0) +
    (m.capabilities.includes('reasoning') ? 20 : 0) +
    Math.min(ctx / 25000, 30) +
    (0.025 - Math.min(cost, 0.025)) * 600 +
    (3000 - Math.min(lat, 3000)) / 200,
};

export const DEFAULT_MODELS = [
  {
    id: 'deepseek/deepseek-reasoner',
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    family: 'deepseek',
    capabilities: ['reasoning', 'coding', 'verification'],
    contextWindow: 128000,
    maxOutputTokens: 32000,
    costPer1kInput: 0.00055,
    costPer1kOutput: 0.00219,
    latencyTier: 'high',
    latencyMs: 2200,
    supportsTools: true,
    supportsVision: false,
    local: false,
  },
  {
    id: 'deepseek/deepseek-chat',
    provider: 'deepseek',
    model: 'deepseek-chat',
    family: 'deepseek',
    capabilities: ['coding', 'fast'],
    contextWindow: 128000,
    maxOutputTokens: 8192,
    costPer1kInput: 0.00027,
    costPer1kOutput: 0.0011,
    latencyTier: 'low',
    latencyMs: 650,
    supportsTools: true,
    supportsVision: false,
    local: false,
  },
  {
    id: 'anthropic/claude-sonnet-4-5',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    family: 'claude',
    capabilities: ['reasoning', 'coding', 'vision', 'long-context', 'verification'],
    contextWindow: 200000,
    maxOutputTokens: 16384,
    costPer1kInput: 0.003,
    costPer1kOutput: 0.015,
    latencyTier: 'medium',
    latencyMs: 1100,
    supportsTools: true,
    supportsVision: true,
    local: false,
  },
  {
    id: 'openai/gpt-4.1',
    provider: 'openai',
    model: 'gpt-4.1',
    family: 'gpt',
    capabilities: ['coding', 'vision', 'long-context', 'verification'],
    contextWindow: 1000000,
    maxOutputTokens: 32768,
    costPer1kInput: 0.002,
    costPer1kOutput: 0.008,
    latencyTier: 'medium',
    latencyMs: 1050,
    supportsTools: true,
    supportsVision: true,
    local: false,
  },
  {
    id: 'openai/gpt-4.1-mini',
    provider: 'openai',
    model: 'gpt-4.1-mini',
    family: 'gpt',
    capabilities: ['fast', 'coding', 'vision'],
    contextWindow: 128000,
    maxOutputTokens: 16384,
    costPer1kInput: 0.0004,
    costPer1kOutput: 0.0016,
    latencyTier: 'ultra_low',
    latencyMs: 380,
    supportsTools: true,
    supportsVision: true,
    local: false,
  },
  {
    id: 'google/gemini-2.5-pro',
    provider: 'google',
    model: 'gemini-2.5-pro',
    family: 'gemini',
    capabilities: ['reasoning', 'coding', 'vision', 'long-context', 'verification'],
    contextWindow: 1000000,
    maxOutputTokens: 65536,
    costPer1kInput: 0.00125,
    costPer1kOutput: 0.01,
    latencyTier: 'medium',
    latencyMs: 1300,
    supportsTools: true,
    supportsVision: true,
    local: false,
  },
  {
    id: 'google/gemini-2.5-flash',
    provider: 'google',
    model: 'gemini-2.5-flash',
    family: 'gemini',
    capabilities: ['fast', 'vision', 'long-context'],
    contextWindow: 1000000,
    maxOutputTokens: 32768,
    costPer1kInput: 0.00015,
    costPer1kOutput: 0.0006,
    latencyTier: 'ultra_low',
    latencyMs: 320,
    supportsTools: true,
    supportsVision: true,
    local: false,
  },
  {
    id: 'ollama/qwen2.5-coder:32b',
    provider: 'ollama',
    model: 'qwen2.5-coder:32b',
    family: 'qwen',
    capabilities: ['coding', 'local-offline', 'fast'],
    contextWindow: 32768,
    maxOutputTokens: 8192,
    costPer1kInput: 0,
    costPer1kOutput: 0,
    latencyTier: 'medium',
    latencyMs: 900,
    supportsTools: true,
    supportsVision: false,
    local: true,
  },
];

export class MultiModelRouter {
  constructor({ models = null, catalogPath = null, maxFallbacks = 3 } = {}) {
    this.maxFallbacks = maxFallbacks;
    if (models !== null) {
      this.models = models.map((m) => this._normalizeModel(m));
    } else if (catalogPath) {
      this.loadCatalog(catalogPath);
    } else {
      this.models = DEFAULT_MODELS.map((m) => ({ ...m }));
    }
  }

  _normalizeModel(m) {
    const id = m.id ?? m.model;
    const latencyTier = m.latencyTier ?? m.latency_tier ?? 'medium';
    const costBase = COST_TIER_MAP[m.cost_tier] ?? 0.003;
    return {
      ...m,
      id,
      model: m.model ?? id,
      family: m.family ?? '',
      capabilities: m.capabilities ?? m.strengths ?? [],
      contextWindow: m.contextWindow ?? m.context_window ?? 32000,
      maxOutputTokens: m.maxOutputTokens ?? m.max_output_tokens ?? 8192,
      latencyTier,
      latencyMs: m.latencyMs ?? LATENCY_MS_MAP[latencyTier] ?? 1500,
      costPer1kInput: m.costPer1kInput ?? costBase,
      costPer1kOutput: m.costPer1kOutput ?? costBase * 2,
      supportsTools: m.supportsTools ?? m.supports_tools ?? true,
      supportsVision: m.supportsVision ?? m.supports_vision ?? false,
      local: m.local ?? (m.deployment === 'local'),
    };
  }

  loadCatalog(filePath) {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.models;
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error(`Invalid model catalog at '${filePath}': expected non-empty array.`);
    }
    this.models = list.map((m) => this._normalizeModel(m));
    return this.models.length;
  }

  getModel(modelId) {
    return this.models.find((m) => m.id === modelId || m.model === modelId) ?? null;
  }

  filterCandidates({
    profile = 'coding',
    minContextWindow = 0,
    maxCostPer1kInput = Infinity,
    maxCostPer1kOutput = Infinity,
    maxLatencyMs = Infinity,
    maxLatencyTier = null,
    requireTools = false,
    requireVision = false,
    localOnly = false,
    excludeFamilies = [],
    excludeIds = [],
  } = {}) {
    if (maxLatencyTier !== null && !Object.hasOwn(LATENCY_RANK, maxLatencyTier)) {
      throw new Error(`Unknown maxLatencyTier '${maxLatencyTier}'.`);
    }
    const excludedFamilySet = new Set(excludeFamilies.map((f) => f.toLowerCase()));
    const excludedIdSet = new Set(excludeIds);
    const maxTierRank = maxLatencyTier ? LATENCY_RANK[maxLatencyTier] : Infinity;

    return this.models.filter((m) => {
      if (excludedIdSet.has(m.id)) return false;
      if (excludedFamilySet.has(m.family.toLowerCase())) return false;
      if (profile && !m.capabilities.includes(profile)) return false;
      if (m.contextWindow < minContextWindow) return false;
      if (m.costPer1kInput > maxCostPer1kInput) return false;
      if (m.costPer1kOutput > maxCostPer1kOutput) return false;
      if (m.latencyMs > maxLatencyMs) return false;
      if ((LATENCY_RANK[m.latencyTier] ?? 3) > maxTierRank) return false;
      if (requireTools && !m.supportsTools) return false;
      if (requireVision && !m.supportsVision) return false;
      if (localOnly && !m.local) return false;
      return true;
    });
  }

  _scoreModel(m, profile) {
    const cost = m.costPer1kInput + m.costPer1kOutput;
    const scorer = PROFILE_SCORERS[profile] ?? PROFILE_SCORERS.reasoning;
    return Number(scorer(m, cost, m.contextWindow, m.latencyMs).toFixed(2));
  }

  _rank(candidates, profile) {
    return candidates
      .map((m) => ({ model: m, score: this._scoreModel(m, profile) }))
      .sort(byScoreThenId);
  }

  toPiAiConfig(model) {
    return {
      provider: model.provider,
      model: model.model,
      id: model.id,
      contextWindow: model.contextWindow,
      maxTokens: model.maxOutputTokens,
      supportsTools: model.supportsTools,
      supportsVision: model.supportsVision,
    };
  }

  route(options = {}) {
    const profile = options.profile || 'coding';
    if (!CAPABILITY_PROFILES.includes(profile)) {
      throw new Error(`Unknown capability profile '${profile}'. Valid: ${CAPABILITY_PROFILES.join(', ')}`);
    }

    const candidates = this.filterCandidates({
      ...options,
      profile,
      localOnly: options.localOnly ?? (profile === 'local-offline'),
      requireVision: options.requireVision ?? (profile === 'vision'),
    });

    if (candidates.length === 0) {
      throw new Error(`No models match profile '${profile}' with the given constraints.`);
    }

    const ranked = this._rank(candidates, profile);
    const primary = ranked[0].model;
    const fallbacks = ranked.slice(1, 1 + this.maxFallbacks).map((r) => r.model);

    return {
      profile,
      primary,
      fallbacks,
      score: ranked[0].score,
      adapterConfig: this.toPiAiConfig(primary),
      fallbackConfigs: fallbacks.map((m) => this.toPiAiConfig(m)),
      reason: `Selected '${primary.id}' (family=${primary.family}, score=${ranked[0].score}) for profile '${profile}' with ${fallbacks.length} fallback(s).`,
    };
  }

  getFallbackChain(primaryModelId, profile = 'coding') {
    const primary = this.getModel(primaryModelId);
    const candidates = this.filterCandidates({
      profile,
      localOnly: profile === 'local-offline',
      requireVision: profile === 'vision',
      excludeIds: primary ? [primary.id] : [primaryModelId],
    });
    return this._rank(candidates, profile)
      .slice(0, this.maxFallbacks)
      .map((r) => r.model);
  }

  selectCrossVerificationPair(primaryModelId, constraints = {}) {
    const primary = this.getModel(primaryModelId);
    if (!primary) {
      throw new Error(`Primary model '${primaryModelId}' not found in router catalog.`);
    }

    const {
      profile: targetProfile = 'verification',
      excludeIds: extraIds = [],
      excludeFamilies: extraFamilies = [],
    } = constraints;
    const excludeIds = [primary.id, ...extraIds];
    const excludeFamilies = [primary.family, ...extraFamilies];

    const candidates = this.filterCandidates({
      ...constraints,
      profile: targetProfile,
      excludeIds,
      excludeFamilies,
    });

    const pool =
      candidates.length > 0
        ? candidates
        : this.filterCandidates({
            ...constraints,
            profile: null,
            excludeIds,
            excludeFamilies,
          });

    if (pool.length === 0) {
      throw new Error(`No independent model family available to cross-verify '${primary.id}' (family=${primary.family}).`);
    }

    const ranked = pool
      .map((m) => ({
        model: m,
        score: this._scoreModel(m, targetProfile) + (m.provider !== primary.provider ? 20 : 0),
      }))
      .sort(byScoreThenId);

    const verifier = ranked[0].model;
    return {
      primary,
      verifier,
      independentFamily: verifier.family !== primary.family,
      independentProvider: verifier.provider !== primary.provider,
      verifierAdapterConfig: this.toPiAiConfig(verifier),
    };
  }
}

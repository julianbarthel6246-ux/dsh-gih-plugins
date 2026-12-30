/**
 * Capability Awareness & Progressive Disclosure Engine (L0 - L5).
 * Keeps active model context lean while allowing the model to discover and learn
 * hundreds or thousands of capabilities on demand.
 */

import { BM25Index } from './bm25.js';

export const L0_ENVIRONMENT_OVERVIEW =
  '可直接作答。需要时用 cap_discover 查询，installedOnly=true 只看有运行时绑定的条目。' +
  '能力目录（cap_discover / cap_inspect）提供可用资源及其适用边界，组织知识库（org_knowledge_query）提供人类与 AI 领域的参考经验。' +
  'reference 仅为资料。native 走宿主调用。optional 可通过 org_manage 的 activate_tools 按需启用。' +
  '能力描述与历史经验可能存在局限，请以实际执行结果为准。';

function encodeCursor(rev, off, fp) {
  return Buffer.from(JSON.stringify({ rev, off, fp }), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Number.isInteger(parsed.rev) ||
      !Number.isInteger(parsed.off) ||
      parsed.off < 0 ||
      typeof parsed.fp !== 'string'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export class CapabilityAwareness {
  constructor(registry, { enableProactiveHints = false } = {}) {
    this.registry = registry;
    this.enableProactiveHints = enableProactiveHints;
    this.index = new BM25Index({ singleCharWeight: 0.18 });
    this.dirty = true;
    this._unsubscribe = this.registry.onChange((reason) => {
      if (reason !== 'state') this.dirty = true;
    });
  }

  dispose() {
    this._unsubscribe();
  }

  _rebuild() {
    this.index.clear();
    // Browse bound providers first when there is no search text, with deterministic ID tie-breaking.
    const ordered = this.registry.list().slice().sort((a, b) =>
      Number(a.binding === 'reference') - Number(b.binding === 'reference') || a.id.localeCompare(b.id)
    );
    for (const cap of ordered) {
      this.index.addDocument(
        cap.id,
        [
          { text: cap.id, weight: 3 },
          { text: cap.name, weight: 3 },
          { text: cap.domain, weight: 2 },
          { text: cap.purpose, weight: 2 },
          { text: cap.applicability, weight: 1.5 },
          { text: cap.alternatives.join(' '), weight: 1 },
          { text: cap.source, weight: 1 },
        ],
        cap
      );
    }
    this.index.build();
    this.dirty = false;
  }

  /** L0: Ultra-compact environment overview (< 250 tokens). */
  getL0Overview() {
    const domains = this.registry.getDomainsSummary();
    return {
      level: 'L0',
      overview: L0_ENVIRONMENT_OVERVIEW,
      stats: {
        totalCapabilities: this.registry.entries.size,
        domainCount: domains.length,
        domains: domains.map((d) => `${d.domain}(${d.count})`),
      },
    };
  }

  /** L1 / L2: Search capability map and return concise summaries without flooding context. */
  discover({
    query = '',
    domain,
    kind,
    installedOnly = false,
    limit = 8,
    cursor = null,
    declaredInCurrentStep = null,
  } = {}) {
    if (this.dirty) this._rebuild();
    const fp = JSON.stringify([query, domain ?? null, kind ?? null, Boolean(installedOnly)]);
    let offset = 0;

    if (cursor != null) {
      const parsed = decodeCursor(cursor);
      if (!parsed || parsed.rev !== this.registry.catalogRevision || parsed.fp !== fp) {
        return {
          ok: false,
          code: 'STALE_CURSOR',
          error: 'Discovery cursor is invalid or stale after catalog changes. Restart without cursor.',
          level: 'L1-L2',
          query,
          catalogRevision: this.registry.catalogRevision,
          totalMatched: 0,
          returned: 0,
          hasMore: false,
          nextCursor: null,
          capabilities: [],
        };
      }
      offset = parsed.off;
    }

    const page = this.index.searchPage(query, {
      limit,
      offset,
      // Prefer a similarly relevant binding over a catalog note, before pagination.
      boost: (cap) => cap.binding === 'reference' ? 0.75 : 1,
      filter: (cap) => {
        if (domain && cap.domain !== domain) return false;
        if (kind && cap.kind !== kind) return false;
        if (installedOnly && !cap.state.installed) return false;
        return true;
      },
    });

    const nextCursor = page.hasMore ? encodeCursor(this.registry.catalogRevision, page.nextOffset, fp) : null;

    return {
      level: 'L1-L2',
      query,
      totalMatched: page.totalMatched,
      returned: page.returned,
      hasMore: page.hasMore,
      nextCursor,
      catalogRevision: this.registry.catalogRevision,
      capabilities: page.items.map(({ score, item }) => ({
        id: item.id,
        name: item.name,
        domain: item.domain,
        kind: item.kind,
        score,
        purpose: item.purpose,
        state: { ...item.state },
        binding: item.binding ?? 'custom',
        trust_tier: item.trust_tier,
        lifecycle: buildLifecycle(item, declaredInCurrentStep),
        next: usageHint(item, declaredInCurrentStep),
      })),
    };
  }

  /** L2 / L3: Inspect full authoritative contract, applicability, limitations, alternatives, and install hint. */
  inspect(id, { depth = 'full', declaredInCurrentStep = null } = {}) {
    const cap = this.registry.get(id);
    if (!cap) {
      return { found: false, id, message: `Capability '${id}' not found in registry.` };
    }

    const base = {
      found: true,
      id: cap.id,
      version: cap.version,
      name: cap.name,
      domain: cap.domain,
      kind: cap.kind,
      state: { ...cap.state },
      binding: cap.binding ?? 'custom',
      trust_tier: cap.trust_tier,
      lifecycle: buildLifecycle(cap, declaredInCurrentStep),
      next: usageHint(cap, declaredInCurrentStep),
      semantics: {
        purpose: cap.purpose,
        applicability: cap.applicability,
        limitations: cap.limitations,
        alternatives: cap.alternatives,
      },
    };

    if (depth === 'summary') {
      return { level: 'L2', ...base };
    }

    return {
      level: 'L3',
      ...base,
      // Keep the v2 property for compatibility, but never invent an interface.
      authoritative_contract: {
        status: cap.binding === 'reference' ? 'reference_only' : 'registered',
        callable_name: cap.binding === 'reference' ? null : cap.id,
        source: cap.source,
        contract_hash: cap.contract_hash,
        hash_drifted: cap.hash_drifted,
        interface: cap.binding === 'reference' ? null : cap.interface,
        runtime_constraints: cap.runtimeConstraints ?? [],
        dependencies: cap.dependencies,
        external_requirements_unverified: cap.externalRequirements ?? [],
        permissions: cap.permissions,
        install_hint: cap.install_hint,
      },
      learning: {
        examples: cap.examples,
        ...(cap.id === 'org_manage' ? {graphGuide: {
          use:'在 Native 模式用 params.graph 和 params.input。check_graph 仅查结构和可用性，run_graph 执行。每步接收前一步结果，首步接收 params.input。',
          call:'capability 必须为本步已声明且已激活的 optional 本地计算工具，参数为 {input:前一步结果}。',
          serial:'steps 数组顺序执行。parallel 用 branches 数组，各项为 {id,step}，并行度 2 至 4，返回按 id 命名的结果。',
          filter:'source 如 $prev.rows，when 为 {path,op,value}，支持 eq/neq/gt/gte/lt/lte/exists/truthy。aggregate 使用 source、reducer(count/sum/min/max)、field。',
          project:'fields 为输出键到相对路径的映射。branch 需 when、then、else。verify 需 step、assert，断言失败将停止。断言通过不代表独立复核。',
          limits:'最多 24 个节点、8 层。输入参数、中间单值和最终结果各限 64 KiB，输出还受宿主配置约束。'
        }}:{}),
        note: cap.binding === 'reference'
          ? '仅供检索，示例可能是命令行示意。没有绑定可执行的工具，请查看宿主中实际可用的工具。'
          : '使用当前工具声明。任何调用仍须通过宿主策略。',
      },
    };
  }

  /** Optional non-intrusive hint generator for agent/pre-step (disabled by default unless user enables). */
  suggestForContext(userPromptText, { limit = 3 } = {}) {
    if (!this.enableProactiveHints || !userPromptText?.trim()) return null;
    const found = this.discover({ query: userPromptText, limit });
    if (found.capabilities.length === 0) return null;
    return {
      advisoryOnly: true,
      note: '以下能力仅供参考，非必须调用：',
      candidates: found.capabilities.map((c) => `${c.id}: ${c.purpose}`),
    };
  }
}

function buildLifecycle(cap, declaredInCurrentStep) {
  const bound = cap.binding !== 'reference' && Boolean(cap.state.installed);
  const activationRequested = bound && (cap.binding === 'optional' || cap.binding === 'deferred' || cap.binding === 'dynamic')
    ? Boolean(cap.state.visible)
    : false;
  const declared = declaredInCurrentStep instanceof Set ? declaredInCurrentStep.has(cap.id) : null;
  return {
    bound,
    activation_requested: activationRequested,
    declared_in_current_step: declared,
    authorization: cap.state.authorized,
  };
}

function usageHint(cap, declaredInCurrentStep) {
  if (cap.binding === 'reference') return 'documentation_only';
  if (cap.binding === 'native') return 'invoke_through_dsh_subject_to_policy';
  if (cap.state.authorized === false || !cap.state.enabled || !cap.state.installed) return 'unavailable';
  if (!cap.state.visible) return { tool: 'org_manage', action: 'activate_tools', params: { ids: [cap.id] } };
  if (declaredInCurrentStep instanceof Set && !declaredInCurrentStep.has(cap.id)) return 'pending_next_step';
  return 'use_if_declared_for_current_step';
}

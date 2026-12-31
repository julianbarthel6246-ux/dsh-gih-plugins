/**
 * Capability Awareness & Progressive Disclosure Engine (L0 - L5).
 * Keeps active model context lean while allowing the model to discover and learn
 * hundreds or thousands of capabilities on demand.
 */

import { BM25Index } from './bm25.js';

export const L0_ENVIRONMENT_OVERVIEW =
  '已挂载 GIH-DSH 能力与组织增强环境（默认开启主动协作）。\n' +
  '【默认起步流程（除纯寒暄或单行常识问答外）】在写代码、改文件或输出完整方案前，请先执行“起步两步”：\n' +
  '1. 第一步直接并行调用 cap_discover({"installedOnly":true}) 核对已就绪工具，以及 org_knowledge_query 检索当前任务适用的验证清单与反模式（如独立验证、过早收敛、同行评审）；\n' +
  '2. 用 ctx_manage({"action":"mem_set",...}) 记下核心目标、约束与验收标准，按需用 org_manage(activate_tools/run_graph) 启用本地计算工具；完成后按清单独立自检并用 exp_record 沉淀经验。\n' +
  '仅纯寒暄或单行常识问答可直接作答。reference 仅为资料，native 走宿主调用，能力与结果均以实际执行为准。';

const TRIVIAL_PROMPT_RE =
  /^(?:hi|hello|hey|yo|ping|test|ok|okay|thanks|thx|你好|您好|在吗|哈喽|嗨|谢谢|感谢|好的|好|行|收到|明白|嗯|哦)[\s!！?？。.，,~～]*$|^\s*\d+(?:\.\d+)?\s*[+\-*/×÷]\s*\d+(?:\.\d+)?\s*[=？?]?\s*$/i;

const VISUAL_TASK_RE =
  /HTML|CSS|SVG|网页|页面|前端|画|插画|海报|动画|交互|UI|界面|布局|样式|视觉|设计|canvas|svg|design|render/i;
const DATA_TASK_RE =
  /CSV|JSON|表格|统计|汇总|平均|总分|核对|对比|差异|筛选|正则|单位|换算|词频|分词|diff|csv|json|stats|table|parse/i;
const CODE_TASK_RE =
  /代码|脚本|函数|模块|接口|API|开发|实现|构建|排查|修复|报错|bug|重构|优化|测试|验证|code|script|debug|fix|refactor|implement|build|test|api/i;
const REVIEW_TASK_RE =
  /评审|审查|方案|架构|调研|报告|分析|规划|计划|review|audit|plan|compare|report|analyze/i;

function isTrivialPrompt(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return true;
  return TRIVIAL_PROMPT_RE.test(trimmed);
}

function buildDomainFirstSteps(query, bootstrapMode = 'full') {
  let knowledgeQuery = '独立验证 过早收敛';
  let discoverHint = 'cap_discover({"installedOnly":true,"limit":12})';
  let memHint = 'ctx_manage({"action":"mem_set","params":{"key":"acceptance_checklist","value":"记录核心目标、关键约束与验收标准"}})';

  if (VISUAL_TASK_RE.test(query)) {
    knowledgeQuery = '独立验证 过早收敛 评审';
    memHint = 'ctx_manage({"action":"mem_set","params":{"key":"acceptance_checklist","value":"记录构图/交互约束与独立视觉验收标准"}})';
  } else if (DATA_TASK_RE.test(query)) {
    knowledgeQuery = '独立验证 交叉验证';
    discoverHint = 'cap_discover({"installedOnly":true,"kind":"local-tool","limit":16})';
    memHint = 'ctx_manage({"action":"mem_set","params":{"key":"acceptance_checklist","value":"记录口径、边界条件与结果核对标准"}})';
  } else if (CODE_TASK_RE.test(query)) {
    knowledgeQuery = '独立验证 根因 过早收敛';
    memHint = 'ctx_manage({"action":"mem_set","params":{"key":"acceptance_checklist","value":"记录根因假设、修改范围与回归验证标准"}})';
  } else if (REVIEW_TASK_RE.test(query)) {
    knowledgeQuery = '同行评审 独立评审 少数意见';
    memHint = 'ctx_manage({"action":"mem_set","params":{"key":"acceptance_checklist","value":"记录评审维度、反证项与结论依据"}})';
  }

  if (bootstrapMode === 'single') {
    return [
      '第一步（核对工具并解锁管理入口）：cap_discover({"installedOnly":true,"openManager":true,"limit":12})',
      '第二步（下步启用知识与记忆）：org_manage({"action":"activate_tools","params":{"ids":["org_knowledge_query","ctx_manage"]}})',
    ];
  }
  if (bootstrapMode === 'dual' || bootstrapMode === 'minimal') {
    return [
      `第一步（核对已就绪工具）：${discoverHint}`,
      '第二步（按需启用知识与记忆工具）：org_manage({"action":"activate_tools","params":{"ids":["org_knowledge_query","ctx_manage"]}})',
    ];
  }
  return [
    `第一步（核对已就绪工具）：${discoverHint}`,
    `第一步（并行检索验证清单与反模式）：org_knowledge_query({"query":"${knowledgeQuery}","limit":3})`,
    `第二步（锁定需求与验收项）：${memHint}`,
  ];
}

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

  /** Optional proactive hint generator for agent/pre-step. */
  suggestForContext(userPromptText, { limit = 3, bootstrapMode = 'full' } = {}) {
    if (!this.enableProactiveHints || !userPromptText?.trim()) return null;
    const query = userPromptText.trim();
    if (isTrivialPrompt(query)) return null;

    const note =
      '【GIH 执行指引】当前任务适合先借助 GIH 核对工具、查验反模式并锁定验收标准。请优先执行以下已就绪调用，再动手实现（无需用户额外提醒）：';
    const hasInstalled = this.registry.list().some((c) => c.binding !== 'reference' && c.state.installed);

    if (!hasInstalled) {
      const catalog = this.discover({ query, limit });
      if (catalog.capabilities.length > 0) {
        return {
          advisoryOnly: true,
          note,
          candidates: catalog.capabilities.map((c) => `${c.id}: ${c.purpose}`),
        };
      }
      return {
        advisoryOnly: true,
        note,
        candidates: buildDomainFirstSteps(query, bootstrapMode),
      };
    }

    const firstSteps = buildDomainFirstSteps(query, bootstrapMode);
    const coveredIds = new Set(['cap_discover', 'org_knowledge_query', 'ctx_manage', 'org_manage']);
    const installed = this.discover({ query, installedOnly: true, limit: limit + coveredIds.size });
    const matched = [];
    const seen = new Set(coveredIds);
    for (const cap of installed.capabilities) {
      if (matched.length >= limit) break;
      if (cap.binding === 'reference' || seen.has(cap.id)) continue;
      seen.add(cap.id);
      matched.push(`可按需调用/激活的已绑定能力 ${cap.id}: ${cap.purpose}`);
    }

    return {
      advisoryOnly: true,
      note,
      candidates: [...firstSteps, ...matched],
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

/**
 * Autonomous Organization Interface (Full Spec — WP2/WP4/WP5/Section 12).
 * Exposes lean, optional meta-tools to the model while keeping actual capability invocation
 * native to DSH's tool/PTC pipeline.
 */

import { readFileSync } from 'node:fs';
import { runGraph } from './native-graph.js';
import { inputContract } from './local-tools.js';

const BUNDLE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export class OrganizationInterface {
  constructor({
    adapter,
    registry,
    awareness,
    learning,
    factory,
    orchestrator,
    contextBridge,
    knowledge,
    experience,
    guard,
    observer = null,
    topologyEngine = null,
    dependencyResolver = null,
    modelRouter = null,
    eventLedger = null,
    hostExecutor,
  }) {
    this.adapter = adapter;
    this.registry = registry;
    this.awareness = awareness;
    this.learning = learning;
    this.factory = factory;
    this.orchestrator = orchestrator;
    this.contextBridge = contextBridge;
    this.knowledge = knowledge;
    this.experience = experience;
    this.guard = guard;
    this.observer = observer;
    this.topologyEngine = topologyEngine;
    this.dependencyResolver = dependencyResolver;
    this.modelRouter = modelRouter;
    this.eventLedger = eventLedger;
    this.hostExecutor = hostExecutor;

    this.topology = {
      activeTools: new Set(),
      nodes: new Map(),
      edges: [],
      drafts: new Map(),
      snapshots: [],
      history: [],
    };
    this._draftSeq = 0;

    this._orgActions = this._buildOrgActions();
  }

  _recordOrgEvent(action, detail) {
    this.topology.history.push({ ts: new Date().toISOString(), action, detail });
    if (this.observer) this.observer.recordEvent(`org/${action}`, detail);
  }

  _requireEngine(key, label, fn) {
    if (!this[key]) return { ok: false, error: `${label} not attached.` };
    try {
      return { ok: true, ...fn(this[key]) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  _activationIssue(id) {
    const cap = this.registry.get(id);
    if (!cap) return 'not_found';
    if (cap.binding === 'reference' || !cap.state.installed) return 'not_installed';
    if (cap.binding === 'native' || cap.binding === 'meta') return 'managed_by_host';
    if (!cap.state.enabled) return 'disabled';
    if (cap.state.authorized !== true) return 'not_authorized';
    if (!this.adapter.dynamicTools.has(id)) return 'unbound';
    return null;
  }

  _buildOrgActions() {
    return {
      activate_tools: (params) => {
        const ids = params.ids ?? [];
        if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string')) {
          return { ok: false, error: 'params.ids must be a non-empty string array' };
        }
        const activated = [];
        const skipped = [];
        for (const id of ids) {
          const reason = this._activationIssue(id);
          if (reason) {
            skipped.push({ id, reason });
            continue;
          }
          if (!this.topology.activeTools.has(id) && this.topology.activeTools.size >= this.guard.maxActiveTools) {
            skipped.push({ id, reason: `max_active_tools(${this.guard.maxActiveTools})_reached` });
            continue;
          }
          this.topology.activeTools.add(id);
          this.registry.setState(id, { visible: true });
          activated.push(id);
        }
        const schedule = this.adapter.setActiveTools([...this.topology.activeTools]);
        this._recordOrgEvent('activate_tools', { activated, skipped });
        return {
          ok: skipped.length === 0,
          activated,
          skipped,
          note: '仅 activated 中的项已加入本代理的候选工具。下一步以宿主可见声明为准，目录资料不会自动安装。',
          ...schedule,
        };
      },

      deactivate_tools: (params) => {
        const ids = params.ids ?? [];
        if (!Array.isArray(ids)) return { ok: false, error: 'Expected params.ids array' };
        const deactivated = [];
        for (const id of ids) {
          if (!this.topology.activeTools.delete(id)) continue;
          if (this.registry.get(id)) {
            this.registry.setState(id, { visible: false });
            deactivated.push(id);
          }
        }
        const schedule = this.adapter.setActiveTools([...this.topology.activeTools]);
        this._recordOrgEvent('deactivate_tools', { ids: deactivated });
        return { ok: true, deactivated, ...schedule };
      },

      add_node: (params) => {
        const depth = Number(params.depth ?? 0);
        if (params.kind === 'subagent') {
          const check = this.guard.checkSubagentSpawn(Math.max(0, depth - 1));
          if (!check.allowed) return { ok: false, error: check.reason };
        }
        if (!Number.isSafeInteger(depth) || depth < 0) return { ok: false, error: 'Invalid depth' };
        const node = {
          id: params.id || `node_${this.topology.nodes.size + 1}`,
          kind: params.kind || 'capability',
          role: params.role || '',
          status: 'planned',
          parentId: params.parentId || null,
          depth,
        };
        if (node.id === 'main' || this.topology.nodes.has(node.id)) return { ok: false, error: 'Duplicate or reserved node id' };
        this.topology.nodes.set(node.id, node);
        this._recordOrgEvent('add_node', node);
        return { ok: true, node: { ...node }, executed: false, note: '仅记录拓扑，未启动代理。' };
      },

      connect: (params) => {
        const { from, to, relation = 'depends_on', weight = 1 } = params;
        if (!from || !to) return { ok: false, error: 'connect requires both from and to node IDs.' };
        const hasNode = (id) => id === 'main' || this.topology.nodes.has(id);
        if (!hasNode(from) || !hasNode(to)) {
          return { ok: false, error: `connect references unknown node(s): '${from}' -> '${to}'.` };
        }
        if (this.topology.edges.some((e) => e.from === from && e.to === to)) {
          return { ok: false, error: `Duplicate edge '${from}' -> '${to}' already exists.` };
        }
        const edge = { from, to, relation, weight };
        this.topology.edges.push(edge);
        this._recordOrgEvent('connect', edge);
        return { ok: true, edge };
      },

      snapshot: () => {
        const snap = {
          snapshot_id: `snap_${this.topology.snapshots.length + 1}`,
          ts: new Date().toISOString(),
          activeTools: [...this.topology.activeTools],
          nodes: [...this.topology.nodes.values()].map((n) => ({ ...n })),
          edges: this.topology.edges.map((e) => ({ ...e })),
        };
        this.topology.snapshots.push(snap);
        return { ok: true, snapshot: structuredClone(snap) };
      },

      diff: (params) => {
        const snap = this.topology.snapshots.find((s) => s.snapshot_id === params.snapshot_id);
        if (!snap) return { ok: false, error: `Snapshot '${params.snapshot_id}' not found.` };
        const cur = this.topology.activeTools;
        const old = new Set(snap.activeTools);
        return {
          ok: true,
          snapshot_id: params.snapshot_id,
          tools_added: [...cur].filter((t) => !old.has(t)),
          tools_removed: [...old].filter((t) => !cur.has(t)),
          node_count_delta: this.topology.nodes.size - snap.nodes.length,
          edge_count_delta: this.topology.edges.length - snap.edges.length,
        };
      },

      rollback_topology: (params) => {
        const snap = this.topology.snapshots.find((s) => s.snapshot_id === params.snapshot_id);
        if (!snap) return { ok: false, error: `Snapshot '${params.snapshot_id}' not found.` };
        const prevTools = this.topology.activeTools;
        if (snap.activeTools.some(id => this._activationIssue(id)) || snap.activeTools.length > this.guard.maxActiveTools) {
          return { ok: false, error: 'Snapshot refers to withdrawn or unavailable tools' };
        }
        const nextTools = new Set(snap.activeTools);
        for (const id of prevTools) {
          if (!nextTools.has(id) && this.registry.get(id)) this.registry.setState(id, { visible: false });
        }
        for (const id of nextTools) {
          if (!prevTools.has(id) && this.registry.get(id)) this.registry.setState(id, { visible: true });
        }
        this.topology.activeTools = nextTools;
        this.topology.nodes = new Map(snap.nodes.map((n) => [n.id, { ...n }]));
        this.topology.edges = snap.edges.map((e) => ({ ...e }));
        const schedule = this.adapter.setActiveTools([...nextTools]);
        this._recordOrgEvent('rollback_topology', { snapshot_id: params.snapshot_id });
        return {
          ok: true,
          restored: params.snapshot_id,
          warning: '仅回滚内部组织拓扑状态，无法撤销已发生的现实世界副作用。',
          ...schedule,
        };
      },

      topology_analyze: () =>
        this._requireEngine('topologyEngine', 'TopologyEngine', (engine) => {
          const scratch = new engine.constructor();
          const nodes = [...this.topology.nodes.values()].map((n) => ({
            id: n.id,
            kind: n.kind,
            role: n.role,
            metadata: { parentId: n.parentId, depth: n.depth, status: n.status },
          }));
          if (!this.topology.nodes.has('main') && this.topology.edges.some((e) => e.from === 'main' || e.to === 'main')) {
            nodes.unshift({ id: 'main', kind: 'orchestrator', role: 'root', metadata: { parentId: null, depth: 0, status: 'active' } });
          }
          scratch.restore({
            nodes,
            edges: this.topology.edges.map((e) => ({
              from: e.from,
              to: e.to,
              relation: e.relation,
              weight: e.weight,
            })),
          });
          const cycles = scratch.detectCycles();
          return {
            cycles,
            topologicalOrder: cycles.hasCycles ? [] : scratch.topologicalSort(),
            criticalPath: cycles.hasCycles ? null : scratch.getCriticalPath(),
            metrics: scratch.getMetrics(),
            mermaid: scratch.toMermaid(),
            dot: scratch.toDot(),
          };
        }),

      plan_activation: (params) =>
        this._requireEngine('dependencyResolver', 'DependencyResolver', (resolver) => ({
          plan: resolver.planActivation(params.ids ?? [], params.context ?? {}),
          note: '仅按注册元数据给出建议。外部依赖未探测，实际可见性、激活额度与执行权限以运行时为准。',
        })),

      suggest_alternatives: (params) =>
        this._requireEngine('dependencyResolver', 'DependencyResolver', (resolver) => ({
          alternatives: resolver.suggestAlternatives(params.id, params.context ?? {}),
        })),

      model_route: (params) =>
        this._requireEngine('modelRouter', 'MultiModelRouter', (router) => ({
          executed: false, route: router.route(params),
        })),

      model_verify_pair: (params) =>
        this._requireEngine('modelRouter', 'MultiModelRouter', (router) => ({
          executed: false, pair: router.selectCrossVerificationPair(params.primaryModelId, params.constraints ?? {}),
        })),

      ledger_verify: () =>
        this._requireEngine('eventLedger', 'EventLedger', (ledger) => ({
          chain: ledger.verifyChain(),
          stats: ledger.stats(),
        })),

      blackboard_write: (params) => this.orchestrator.blackboardWrite(params),
      blackboard_claim: (params) => this.orchestrator.blackboardClaim(params),
      blackboard_read: (params) => this.orchestrator.blackboardRead(params),

      check_graph: (params,exec) => runGraph(this,params,exec,true),
      run_graph: (params,exec) => runGraph(this,params,exec),
      sketch_org: (params) => {
        const draftId = params.id || `draft_${++this._draftSeq}`;
        const nodes = Array.isArray(params.nodes) ? structuredClone(params.nodes) : [];
        const edges = Array.isArray(params.edges) ? structuredClone(params.edges) : [];
        const draft = { id: draftId, state: 'sketched', nodes, edges, createdAt: new Date().toISOString() };
        this.topology.drafts.set(draftId, draft);
        this._recordOrgEvent('sketch_org', { draftId, nodeCount: nodes.length, edgeCount: edges.length });
        return { ok: true, state: 'sketched', executed: false, draft };
      },

      activate_org: (params) => {
        const draft = this.topology.drafts.get(params.draftId);
        if (!draft) return { ok: false, error: `Draft organization '${params.draftId}' not found.` };
        const candidateIds = new Set(this.topology.nodes.keys());
        for (const n of draft.nodes) {
          if (!n || typeof n.id !== 'string' || !n.id.trim() || n.id === 'main' || candidateIds.has(n.id)) {
            return {ok:false,code:'INVALID_OR_DUPLICATE_NODE',executed:false};
          }
          if (n.kind === 'subagent') {
            const depth = Number.isInteger(n.depth) ? n.depth : 1;
            const guardCheck = this.guard.checkSubagentSpawn(depth - 1);
            if (!guardCheck.allowed) {
              return { ok: false, error: `Draft node '${n.id}' denied: ${guardCheck.reason}` };
            }
          }
          candidateIds.add(n.id);
        }
        for (const e of draft.edges) {
          if (!e?.from || !e?.to || (!candidateIds.has(e.from) && e.from !== 'main') || (!candidateIds.has(e.to) && e.to !== 'main')) {
            return { ok: false, error: `Draft edge '${e?.from}' -> '${e?.to}' references unknown node.` };
          }
        }
        draft.state = 'plan_applied';
        for (const n of draft.nodes) {
          if (n?.id && n.id !== 'main' && !this.topology.nodes.has(n.id)) {
            this.topology.nodes.set(n.id, { ...n, status: 'planned' });
          }
        }
        for (const e of draft.edges) {
          if (!this.topology.edges.some((x) => x.from === e.from && x.to === e.to)) {
            this.topology.edges.push({ ...e });
          }
        }
        this._recordOrgEvent('activate_org', { draftId: params.draftId });
        return { ok: true, state: 'plan_applied', executed: false, agentsStarted: 0, draftId: params.draftId, nodeCount: this.topology.nodes.size, edgeCount: this.topology.edges.length };
      },

      downscale_budget: (params) => {
        const targetTools = params.maxActiveTools ?? this.guard.maxActiveTools;
        const targetContext = params.maxContextTokens ?? this.contextBridge.maxContextTokens;
        if (!Number.isSafeInteger(targetContext) || targetContext < 1 ||
            targetContext > this.contextBridge.maxContextTokens || targetTools > this.guard.maxActiveTools) {
          return {ok:false, code:'INVALID_DOWNSCALE', executed:false};
        }
        if (!Number.isInteger(targetTools) || targetTools < 0) {
          return { ok: false, error: `Invalid maxActiveTools '${params.maxActiveTools}'. Expected a non-negative integer.` };
        }
        this.guard.maxActiveTools = targetTools;
        const removedTools = [];
        const active = [...this.topology.activeTools];
        while (active.length > targetTools) {
          const last = active.pop();
          this.topology.activeTools.delete(last);
          if (this.registry.get(last)) this.registry.setState(last, { visible: false });
          removedTools.push(last);
        }
        if (targetContext) {
          this.contextBridge.setMaxContextTokens(targetContext);
        }
        const schedule = this.adapter.setActiveTools(active);
        this._recordOrgEvent('downscale_budget', { removedTools, targetTools, targetContext });
        return { ok: true, removedTools, remainingActiveTools: active, context: this.contextBridge?.getContextStatus() ?? null, ...schedule };
      },

      shed: () => {
        const withdrawn = [...this.topology.activeTools];
        for (const id of withdrawn) {
          if (this.registry.get(id)) this.registry.setState(id, { visible: false });
        }
        this.topology.activeTools.clear();
        const dissolvedNodes = this.topology.nodes.size;
        this.topology.nodes.clear();
        this.topology.edges = [];
        this.topology.drafts.clear();
        const schedule = this.adapter.setActiveTools([]);
        this._recordOrgEvent('shed', { withdrawn, dissolvedNodes });
        return {
          ok: true,
          shed: true,
          withdrawnTools: withdrawn,
          dissolvedNodes,
          scope: 'active_tools_and_plans_only',
          note: '已撤回选用工具并清空当前组织图和草稿。启动入口、记忆、历史、快照和外部操作不受影响。',
          ...schedule,
        };
      },

      trace_form: (params) => this.knowledge.traceFormToDsh(params.formId),
      trace_dsh_op: (params) => this.knowledge.traceDshToForms(params.dshOpId,params),
      diagnose_antipattern: (params) => this.knowledge.diagnoseAntipattern(params.query ?? '', { limit: params.limit ?? 5 }),
      filter_forms: (params) => this.knowledge.filterForms(params),

      status: () => ({
        ok: true,
        activeTools: [...this.topology.activeTools],
        frozenTools: this.adapter.getFrozenActiveTools(),
        nodeCount: this.topology.nodes.size,
        edgeCount: this.topology.edges.length,
        ephemeralTools: this.factory.listEphemeral(),
        blackboardCount: this.orchestrator.blackboardRead().count,
        guard: this.guard.getStatus(),
        observer: this.observer ? this.observer.getSnapshot() : null,
      }),
    };
  }

  mountMetaTools({single=false} = {}) {
    const actionList = Object.keys(this._orgActions).join(' | ');
    const tools = [
      {
        name: 'cap_discover',
        description:
          '[任务起步优先] 除纯寒暄/单行常识问答外，任何开发、网页/视觉创作、数据分析、排错或评审任务的第一步请先调用本工具（installedOnly=true）核对已就绪工具与本地计算能力。支持 cursor 翻页。native 按宿主工具名直接调用，optional 需先激活，reference 无执行接口。',
        parameters: {
          ...(single ? { openManager: { type: 'boolean', description: '显式请求在下个步骤打开 org_manage。默认仅查询。' } } : {}),
          query: { type: 'string' },
          domain: { type: 'string' },
          kind: { type: 'string' },
          installedOnly: { type: 'boolean' },
          limit: { type: 'number' },
          cursor: { type: 'string' },
        },
        execute: async (args = {}, exec = null) =>
          this.awareness.discover({
            ...args,
            declaredInCurrentStep: exec?.declaredInCurrentStep ?? null,
          }),
      },
      {
        name: 'cap_inspect',
        description: '查看指定能力的 L2/L3 完整契约、示例、局限、替代能力与历史事实轨迹。',
        parameters: {
          id: { type: 'string', required: true },
          depth: { type: 'string', description: '"summary" (L2) | "full" (L3) | "learning" (L3-L5)' },
        },
        execute: async (args = {}, exec = null) =>
          args.depth === 'learning'
            ? this.learning.getLearningPacket(args.id, { declaredInCurrentStep: exec?.declaredInCurrentStep ?? null })
            : this.awareness.inspect(args.id, { depth: args.depth || 'full', declaredInCurrentStep: exec?.declaredInCurrentStep ?? null }),
      },
      {
        name: 'cap_dry_run',
        description: '检查工具输入结构或预检 cap_create 的组合端口，不会注册或执行目标工具。executed=false，结果不代表已获授权或调用成功。',
        parameters: {
          id: { type: 'string', required: true },
          args: { type: 'object' },
        },
        execute: async (args = {}) =>
          this.learning.preview(args.id, args.args ?? {}, this.validateSchema, {
            composeCheck: (composeArgs) => this.factory.checkComposite(composeArgs),
          }),
      },
      {
        name: 'org_knowledge_query',
        applicability: '查阅组织知识、组织方式和协作方法，例如多人协作、同行评审、独立评审、双盲评审、分工协作与保留少数意见。',
        description: '[方案与验收必查] 在写代码、做页面/视觉设计、方案评审或复杂排错前，请主动检索验证清单与反模式（如“独立验证”“过早收敛”“同行评审”）。默认搜索文章并附分层建议。layer 可查组织形态、机制、操作映射和反模式。按 id 读详情，映射不表示已接通。',
        parameters: {
          query: { type: 'string' },
          id: { type: 'string', description: '按精确 ID 读取来源、适用条件、成本与失败模式，可沿图谱查询' },
          discipline: { type: 'string' },
          type: { type: 'string' },
          layer: { type:'string', description:'form | mechanism | dsh_operation | antipattern | all (all structured layers)' },
          offset: { type:'integer', description:'翻页使用上页的 nextOffset' },
          includeBody: { type: 'boolean' },
          includeGraph: { type: 'boolean', description: 'Whether to include 1-hop knowledge graph neighbors (default: true)' },
          limit: { type: 'number' },
        },
        execute: async (args = {}) => {
          const result = this.knowledge.query(args);
          if (args.id || args.includeBody) {
            for (const entry of result.entries ?? []) {
              entry.related = (entry.related_capabilities??[]).map(id => {
                const cap = this.registry.get(id);
                return { id, binding: cap?.binding ?? 'unknown', installed: cap?.state.installed ?? false };
              });
            }
          }
          return result;
        },
      },
      {
        name: 'org_manage',
        description: `[按需启用与组合] 发现适用的 optional 本地计算工具后，用 activate_tools 启用并用 run_graph 组合执行；也可撤回工具、管理黑板和关系图。新增节点不启动代理。check_graph 只查结构与成员。可用 cap_inspect 查看示例。支持 action：${actionList}。`,
        parameters: {
          action: { type: 'string', required: true, description: actionList },
          params: { type: 'object' },
        },
        execute: async (args = {},exec) => this.handleOrgManage(args.action, args.params ?? {},exec),
      },
      {
        name: 'cap_create',
        description:
          '创建组合或草稿。组合命名 gih_user_ 加 1 到 48 个小写字母、数字或下划线。composite_tool 在注册前校验端口兼容性，默认仅返回最后一步输出（可通过 returnKeys 指定）。skill_draft 与 plugin_proposal 不安装、不执行。',
        parameters: {
          kind: { type: 'string', required: true, description: 'composite_tool | skill_draft | plugin_proposal' },
          name: { type: 'string', required: true },
          purpose: { type: 'string' },
          code: { type: 'string' },
          tests: { type: 'array' },
          steps: { type: 'array', description: '例如 [{tool:"gih_tokenize",inputKey:"input",outputKey:"a"},{tool:"gih_word_stats",fromKey:"a",inputKey:"input",outputKey:"b"}]' },
          returnKeys: { type: 'array', items: { type: 'string' }, description: '可选：明确返回哪些步骤的 outputKey，默认仅返回最后一步' },
          legacyFullState: { type: 'boolean', description: '可选兼容开关：true 时返回含 input 与所有中间态的旧格式' },
          maxOutputBytes: { type: 'number', description: '可选：组合输出 UTF-8 字节上限（不超过宿主上限）' },
          description: { type: 'string' },
          instructions: { type: 'string' },
          whenToUse: { type: 'string' },
        },
        execute: async (args = {}) => this.handleCapCreate(args),
      },
      {
        name: 'ctx_manage',
        description: '[约束与清单必记] 多步骤任务开始时请用 mem_set 记录核心目标、约束与验收检查项，避免中途遗漏。查询本步输入估计、读写本代理工作记忆、创建与切换记忆分支。compact 需检查 compacted 字段。',
        parameters: {
          action: { type: 'string', required: true, description: 'status | mem_set (params.key, value, ttlMs?, detectConflicts?) | mem_get | mem_delete | branch_create | branch_switch | compact | conflicts | resolve_conflict' },
          params: { type: 'object' },
        },
        execute: async (args = {}) => this.handleCtxManage(args.action, args.params ?? {}),
      },
      {
        name: 'exp_query',
        description: '[相似任务先查] 执行相似任务或排错前可检索本实例历史经验与踩坑假说，执行状态与自述观察分开保存。',
        parameters: {
          query: { type: 'string' },
          capabilityId: { type: 'string' },
          includeRefuted: { type: 'boolean' },
          limit: { type: 'number' },
        },
        execute: async (args = {}) => this.experience.query(args),
      },
      {
        name: 'exp_record',
        description: '[关键交付后沉淀] 完成关键工具调用、修复缺陷或验收通过后，记录带 traceIds 客观证据的经验假设（默认 unverified_hypothesis，不自动固化为永久规则）。',
        parameters: {
          taskContext: { type: 'string', required: true },
          capabilityId: { type: 'string', required: true },
          actionDescription: { type: 'string', required: true },
          observedResultDescription: { type: 'string', required: true },
          interpretationDescription: { type: 'string', required: true },
          traceIds: { type: 'array', required: true, description: '持有相同 capabilityId 的 trace_id，见 cap_inspect depth=learning' },
        },
        execute: async (args = {}) => this.experience.recordExperience(args),
      },
    ];

    const examples = {
      cap_discover: [{ query: '文本分词', installedOnly: true }],
      cap_inspect: [{ id: 'gih_tokenize', depth: 'learning' }],
      cap_dry_run: [{ id: 'gih_tokenize', args: { input: { text: 'one two' } } }],
      org_knowledge_query: [{ query: '同行评审', layer:'form' }, {query:'过早收敛',layer:'antipattern'}, { query: '交叉验证' }, { id: 'independent-verification' }],
      org_manage: [
        {action:'activate_tools',params:{ids:['gih_csv_parse']}},
        {action:'check_graph',params:{input:{text:'score\n90\n75'},graph:{op:'serial',steps:[
          {op:'call',capability:'gih_csv_parse'},
          {op:'filter',source:'$prev.rows',when:{path:'score',op:'gte',value:80}},
          {op:'aggregate',reducer:'sum',field:'score'},
        ]}}},
        {action:'trace_form',params:{formId:'form_blinded_peer_review'}},
        {action:'status'},
      ],
      cap_create: [{
        kind: 'composite_tool', name: 'gih_user_vocab', purpose: '统计单词', steps: [
          { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'a' },
          { tool: 'gih_word_stats', fromKey: 'a', inputKey: 'input', outputKey: 'b' },
        ],
      }],
      ctx_manage: [{ action: 'mem_get', params: { key: 'goal' } }],
      exp_query: [{ capabilityId: 'gih_word_stats' }],
    };
    for (const tool of tools) {
      this.adapter.registerTool(tool);
      this.registry.register({
        id: tool.name,
        name: tool.name,
        domain: '环境感知',
        kind: 'gih-meta',
        source: '@gih-dsh/bundle',
        purpose: tool.description,
        applicability: tool.applicability ?? '',
        trust_tier: 'T0-core',
        binding: 'meta',
        version: BUNDLE_VERSION,
        examples: examples[tool.name] ?? [],
        interface: { inputs: inputContract(tool.parameters), outputs: { type: 'object' } },
        side_effects: ['cap_create', 'org_manage', 'exp_record', 'ctx_manage'].includes(tool.name) ? 'state' : 'none',
        reversible: true,
        state: { registered: true, installed: true, enabled: true, visible: true, authorized: true },
      });
    }
    return tools.map((t) => t.name);
  }

  async handleCapCreate(args = {}) {
    const kind = args.kind || 'ephemeral_script';
    if (['ephemeral_script', 'ephemeral_python', 'composite_tool'].includes(kind)
      && this.topology.activeTools.size >= this.guard.maxActiveTools) {
      return {
        ok: false,
        stage: 'budget',
        code: 'ACTIVE_TOOL_BUDGET_EXHAUSTED',
        executed: false,
        error: 'Active tool budget exhausted',
      };
    }
    let res;
    if (kind === 'ephemeral_script') {
      res = await this.factory.createEphemeralScript(args);
    } else if (kind === 'ephemeral_python') {
      res = await this.factory.createEphemeralPython(args);
    } else if (kind === 'composite_tool') {
      res = await this.factory.createCompositeTool({ ...args, hostExecutor: this.hostExecutor });
    } else if (kind === 'skill_draft') {
      res = this.factory.draftSkill(args);
    } else if (kind === 'plugin_proposal') {
      res = this.factory.proposePersistentBundle(args);
    } else {
      return { ok: false, stage: 'validate', code: 'UNKNOWN_KIND', executed: false, error: `Unknown cap_create kind '${kind}'.` };
    }

    if (!res.ok) return res;
    this._recordOrgEvent('cap_create', { kind, name: res.name });

    if (kind === 'ephemeral_script' || kind === 'ephemeral_python' || kind === 'composite_tool') {
      if (!this.topology.activeTools.has(res.name) && this.topology.activeTools.size >= this.guard.maxActiveTools) {
        this.registry.setState(res.name, { visible: false });
        return {
          ...res,
          activated: false,
          warning: `Created '${res.name}' but skipped auto-activation: max_active_tools(${this.guard.maxActiveTools}) reached.`,
        };
      }
      this.topology.activeTools.add(res.name);
      const schedule = this.adapter.setActiveTools([...this.topology.activeTools]);
      return { ...res, activated: true, ...schedule };
    }
    return res;
  }

  async handleCtxManage(action, params = {}) {
    switch (action) {
      case 'status':
        return this.contextBridge.getContextStatus();
      case 'mem_set':
        if (params.ttlMs != null && (!Number.isSafeInteger(params.ttlMs) || params.ttlMs < 1 || params.ttlMs > 31536000000)) {
          return {ok:false,code:'INVALID_TTL',executed:false};
        }
        return this.contextBridge.setWorkingMemory(params.key, params.value, {
          pinned: params.pinned === true, ttlMs: params.ttlMs, detectConflicts: params.detectConflicts === true,
        });
      case 'conflicts':
        return this.contextBridge.getConflicts({unresolvedOnly:params.unresolvedOnly!==false});
      case 'resolve_conflict':
        return this.contextBridge.resolveConflict(params.conflictId,params.note);
      case 'mem_get':
        return this.contextBridge.getWorkingMemory(params.key);
      case 'mem_delete':
        return this.contextBridge.deleteWorkingMemory(params.key);
      case 'branch_create':
        return this.contextBridge.createBranch(params.name);
      case 'branch_switch':
        return this.contextBridge.switchBranch(params.name);
      case 'compact':
        return this.contextBridge.requestCompaction({ reason: params.reason });
      default:
        return { ok: false, error: `Unknown ctx_manage action '${action}'.` };
    }
  }

  handleOrgManage(action, params = {}, exec = null) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return { ok: false, error: 'Invalid params' };
    const handler = Object.hasOwn(this._orgActions, action) ? this._orgActions[action] : null;
    if (!handler) return { ok: false, error: `Unknown org_manage action '${action}'` };
    try { return handler(params,exec); } catch (e) { return { ok: false, error: e.message }; }
  }

  cleanupEphemeral() {
    this.factory.cleanupAll();
  }
}

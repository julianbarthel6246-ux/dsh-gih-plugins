/**
 * Multi-Disciplinary 3-Layer Organization Knowledge Space (GIH-DSH v3.1).
 * Supports lazy loading, deep Markdown+YAML articles across 9+ disciplines,
 * structured 3-layer exploratory graphs (Forms <-> Mechanisms <-> DSH Operations + Antipatterns),
 * modular `view: "practice"` single-mechanism retrieval, everyday Chinese search aliases,
 * and dynamic runtime DSH availability annotations distinct from static mapping metadata.
 * Strictly exploratory: never acts as a fixed decision tree or workflow router.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BM25Index } from './bm25.js';

export const REQUIRED_DISCIPLINES = [
  'scientific-method',
  'software-engineering',
  'organization-management',
  'cybernetics-systems',
  'cognitive-science',
  'economics-operations-research',
  'governance-institutions',
  'biology-complex-systems',
  'ai-computer-science',
];

function stripQuotes(value) {
  if (
    value.length >= 2 &&
    ((value[0] === '"' && value.at(-1) === '"') || (value[0] === "'" && value.at(-1) === "'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function splitInlineYamlArray(inner) {
  const items = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        cur += inner[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ',') {
      const trimmed = cur.trim();
      if (trimmed) items.push(trimmed);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const tail = cur.trim();
  if (tail) items.push(tail);
  return items;
}

function parseScalarOrArray(rawVal) {
  const val = rawVal.trim();
  if (val === '' || val === '[]') return [];
  if (val.startsWith('[') && val.endsWith(']')) {
    return splitInlineYamlArray(val.slice(1, -1));
  }
  return stripQuotes(val);
}

const toList = (val) => (Array.isArray(val) ? val : val ? [val] : []);

function findAntiPatternSection(sections) {
  const key = Object.keys(sections).find((h) => h.includes('反适用') || h.includes('何时不'));
  return key ? sections[key] : '';
}

export function parseFrontmatterMarkdown(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
  if (!match) {
    return { meta: {}, body: raw.trim(), sections: {} };
  }
  const [, yamlBlock, body = ''] = match;
  const meta = {};
  let currentKey = null;

  for (const line of yamlBlock.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentKey) {
      if (!Array.isArray(meta[currentKey])) meta[currentKey] = [];
      meta[currentKey].push(stripQuotes(listMatch[1].trim()));
      continue;
    }

    const kvMatch = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (kvMatch) {
      const [, key, val] = kvMatch;
      currentKey = key;
      meta[key] = parseScalarOrArray(val);
    }
  }

  const sectionLines = { _intro: [] };
  let activeHeading = '_intro';
  for (const line of body.split(/\r?\n/)) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) {
      activeHeading = h[1].trim();
      sectionLines[activeHeading] = [];
    } else {
      sectionLines[activeHeading].push(line);
    }
  }
  const sections = {};
  for (const [heading, lines] of Object.entries(sectionLines)) {
    const text = lines.join('\n').trim();
    if (heading !== '_intro' || text) sections[heading] = text;
  }

  return { meta, body: body.trim(), sections };
}

/**
 * Annotate a static DSH operation mapping with dynamic live host availability.
 * Viewing an operation mapping never grants permissions or implies availability.
 */
function annotateDshOpRuntime(op, runtimeContext = null) {
  if (!op) return op;
  const staticBinding = op.binding ?? op.status ?? 'unknown';
  if (staticBinding === 'no_tool') {
    return {
      ...op,
      static_mapping: staticBinding,
      runtime_availability: 'no_tool',
      runtime_note: '无需额外工具，模型可直接完成。',
    };
  }
  if (!runtimeContext) {
    return {
      ...op,
      static_mapping: staticBinding,
      runtime_availability: 'not_probed',
      runtime_note: '仅静态映射说明，实际可用性与权限以当前 ToolStep 宿主声明为准。',
    };
  }
  const declared = runtimeContext.declaredInCurrentStep instanceof Set ? runtimeContext.declaredInCurrentStep : new Set();
  const registered = runtimeContext.registeredIds instanceof Set ? runtimeContext.registeredIds : new Set();

  // Map known dsh_op IDs to host/GIH tool names
  const opToolCandidates = {
    dsh_op_subagent_spawn: ['subagent', 'subagent_fork'],
    dsh_op_subagent_message: ['send_message'],
    dsh_op_subagent_wait: ['wait_agent'],
    dsh_op_subagent_interrupt: ['interrupt_agent'],
    dsh_op_team_task: ['team_task_create', 'team_task_list', 'team_task_update'],
  };
  const candidates = opToolCandidates[op.id] ?? (op.tool ? [op.tool] : []);
  if (candidates.length > 0) {
    const inStep = candidates.filter((t) => declared.has(t));
    if (inStep.length > 0) {
      return {
        ...op,
        static_mapping: staticBinding,
        runtime_availability: 'available_in_step',
        matched_tools: inStep,
        runtime_note: '已在当前 ToolStep 声明中检测到对应工具；实际调用仍受宿主授权与策略约束。',
      };
    }
    const onHost = candidates.filter((t) => registered.has(t));
    if (onHost.length > 0) {
      return {
        ...op,
        static_mapping: staticBinding,
        runtime_availability: 'registered_not_declared_in_step',
        matched_tools: onHost,
        runtime_note: '已在注册表中检测到，但本步尚未声明（可能需先激活或在宿主侧开启）。',
      };
    }
    return {
      ...op,
      static_mapping: staticBinding,
      runtime_availability: 'not_detected_on_host',
      matched_tools: [],
      runtime_note: '当前宿主未检测到对应工具，建议采用单代理替代或降级方案。',
    };
  }

  return {
    ...op,
    static_mapping: staticBinding,
    runtime_availability: staticBinding === 'plugin_provided' ? 'plugin_provided' : 'host_unverified',
    runtime_note: '静态映射仅供参考；实际能力与权限以当前宿主声明为准。',
  };
}

export class OrgKnowledgeSpace {
  constructor({ lazyDir = null } = {}) {
    this._lazyDir = lazyDir;
    this._loaded = false;
    this.entries = new Map();
    this.graphAdjacency = new Map();
    this.index = new BM25Index();

    // 3-Layer + Antipattern structured stores
    this.forms = new Map();
    this.mechanisms = new Map();
    this.dshOperations = new Map();
    this.antipatterns = new Map();
    this.layerIndex = new BM25Index();
  }

  ensureLoaded() {
    if (!this._loaded && this._lazyDir) {
      this.loadDirectory(this._lazyDir);
    }
    return this._loaded;
  }

  loadDirectory(dirPath) {
    this._lazyDir = dirPath;
    this.entries.clear();
    const files = readdirSync(dirPath).filter((f) => f.endsWith('.md')).sort();
    for (const file of files) {
      const fullPath = join(dirPath, file);
      const raw = readFileSync(fullPath, 'utf8');
      const { meta, body, sections } = parseFrontmatterMarkdown(raw);
      const id = meta.id || file.replace(/\.md$/, '');
      if (this.entries.has(id)) throw new Error(`Duplicate knowledge id: ${id}`);
      this.entries.set(id, {
        id,
        file,
        title: meta.title || id,
        type: meta.type || 'pattern',
        disciplines: toList(meta.disciplines),
        alt_labels: toList(meta.alt_labels),
        status: meta.status || 'draft',
        license_basis: meta.license_basis || 'original-synthesis',
        related_capabilities: toList(meta.related_capabilities),
        evidence_grade: meta.evidence_grade || 'medium',
        sections,
        body,
      });
    }
    this._loadGraph(join(dirPath, 'graph.json'));
    this._loadThreeLayers(join(dirPath, 'layers'));
    this._rebuildIndex();
    this._loaded = true;
    return this.entries.size;
  }

  _loadJsonLayer(filePath, targetMap) {
    targetMap.clear();
    if (!existsSync(filePath)) return;
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    for (const item of raw.entries ?? []) {
      if (!item.id || targetMap.has(item.id)) throw new Error('Missing or duplicate layer ID: ' + item.id);
      targetMap.set(item.id, item);
    }
  }

  _loadThreeLayers(layersDir) {
    this._loadJsonLayer(join(layersDir, 'forms.json'), this.forms);
    this._loadJsonLayer(join(layersDir, 'mechanisms.json'), this.mechanisms);
    this._loadJsonLayer(join(layersDir, 'dsh-operations.json'), this.dshOperations);
    this._loadJsonLayer(join(layersDir, 'antipatterns.json'), this.antipatterns);

    this.layerIndex.clear();
    for (const f of this.forms.values()) {
      this.layerIndex.addDocument(
        f.id,
        [
          { text: f.id, weight: 3 },
          { text: f.zh ?? '', weight: 4 },
          { text: f.title, weight: 3 },
          { text: f.discipline, weight: 2 },
          { text: f.summary, weight: 1.5 },
          { text: f.minimal_practice ?? '', weight: 2 },
          { text: f.when_not_to_use ?? '', weight: 1 },
        ],
        { ...f, _layer: 'form' }
      );
    }
    for (const m of this.mechanisms.values()) {
      this.layerIndex.addDocument(
        m.id,
        [
          { text: m.id, weight: 3 },
          { text: m.zh ?? '', weight: 4 },
          { text: m.search_aliases ?? '', weight: 4 },
          { text: m.title, weight: 3 },
          { text: m.category, weight: 2 },
          { text: m.summary, weight: 1.5 },
          { text: m.minimal_practice ?? '', weight: 2 },
          { text: m.failure_conditions ?? '', weight: 1 },
        ],
        { ...m, _layer: 'mechanism' }
      );
    }
    for (const op of this.dshOperations.values()) {
      this.layerIndex.addDocument(
        op.id,
        [
          { text: op.id, weight: 3 },
          { text: op.zh ?? '', weight: 4 },
          { text: op.title, weight: 3 },
          { text: op.seam ?? '', weight: 2 },
          { text: op.summary, weight: 1.5 },
        ],
        { ...op, _layer: 'dsh_operation' }
      );
    }
    for (const ap of this.antipatterns.values()) {
      this.layerIndex.addDocument(
        ap.id,
        [
          { text: ap.id, weight: 3 },
          { text: ap.zh ?? '', weight: 4 },
          { text: ap.title, weight: 3 },
          { text: ap.mechanism ?? '', weight: 2 },
          { text: (ap.early_warning_signs ?? []).join(' '), weight: 2 },
          { text: ap.llm_manifestation ?? '', weight: 2 },
        ],
        { ...ap, _layer: 'antipattern' }
      );
    }
    this.layerIndex.build();
  }

  _addAdjacency(nodeId, edgeInfo) {
    let list = this.graphAdjacency.get(nodeId);
    if (!list) {
      list = [];
      this.graphAdjacency.set(nodeId, list);
    }
    list.push(edgeInfo);
  }

  _loadGraph(graphPath) {
    this.graphAdjacency.clear();
    if (!existsSync(graphPath)) return;
    const graph = JSON.parse(readFileSync(graphPath, 'utf8'));
    if (!Array.isArray(graph.edges)) {
      throw new Error(`Invalid knowledge graph at ${graphPath}: edges must be an array.`);
    }
    for (const edge of graph.edges) {
      if (!edge.source || !edge.target || !edge.relation) {
        throw new Error(`Invalid knowledge graph edge: ${JSON.stringify(edge)}`);
      }
      this._addAdjacency(edge.source, {
        target: edge.target,
        relation: edge.relation,
        direction: 'out',
        ...(edge.note ? { note: edge.note } : {}),
      });
      this._addAdjacency(edge.target, {
        target: edge.source,
        relation: edge.relation,
        direction: 'in',
        ...(edge.note ? { note: edge.note } : {}),
      });
    }
  }

  getNeighbors(id) {
    this.ensureLoaded();
    const edges = this.graphAdjacency.get(id);
    if (!edges) return [];
    return edges.map((e) => ({
      ...e,
      title: this.entries.get(e.target)?.title ?? e.target,
    }));
  }

  /**
   * Build the modular `view: "practice"` card for any form, mechanism, antipattern, or article.
   * Answers "I only want to borrow this one point — how do I use, simplify, or exit it?"
   */
  getPracticeView(id, { runtimeContext = null } = {}) {
    this.ensureLoaded();
    if (this.mechanisms.has(id)) {
      const m = this.mechanisms.get(id);
      const ops = (m.dsh_ops ?? [])
        .map((opId) => annotateDshOpRuntime(this.dshOperations.get(opId), runtimeContext))
        .filter(Boolean);
      const counters = (m.counters ?? []).map((apId) => this.antipatterns.get(apId)).filter(Boolean);
      return {
        found: true,
        view: 'practice',
        layer: 'mechanism',
        id: m.id,
        zhSummary: m.minimal_practice || m.summary,
        citationId: m.id,
        details: {
          title: m.title,
          zh: m.zh,
          source: m.source_basis ?? '工程推演（未附独立原始文献，适用性需结合当前任务核实）',
          epistemic_status: m.epistemic_status ?? 'engineering_synthesis',
          prerequisites: m.prerequisites ?? '仅在当前任务确实面临对应风险时按需采用。',
          cost: m.cost ?? '取决于是否引入额外轮次或参与者；单人采用时开销低。',
          minimal_practice: m.minimal_practice,
          failure_conditions: m.failure_conditions,
          simplification: m.simplification,
          replaceable_roles: m.replaceable_roles ?? '可由主代理自查承担，或按需分配给独立参与者。',
          information_visibility: m.information_visibility ?? '仅共享当前检查所需的最小输入与验收标准。',
          conflicting_practices: counters.map((ap) => ({ id: ap.id, title: ap.zh || ap.title })),
          exit_conditions: m.exit_conditions,
          single_agent_fallback: m.single_agent_fallback,
          ...(m.when_saves_time ? { when_saves_time: m.when_saves_time } : {}),
          ...(m.extra_cost ? { extra_cost: m.extra_cost } : {}),
          ...(m.conflict_risk ? { conflict_risk: m.conflict_risk } : {}),
          ...(m.when_to_reclaim ? { when_to_reclaim: m.when_to_reclaim } : {}),
          possible_dsh_ops: ops,
        },
        reminder: '可只抽用其中一点或与自创做法组合；查阅资料不创建节点、不启动代理、不授予权限。',
      };
    }

    if (this.forms.has(id)) {
      const f = this.forms.get(id);
      const mechs = (f.mechanisms ?? []).map((mid) => this.mechanisms.get(mid)).filter(Boolean);
      const opMap = new Map();
      for (const m of mechs) {
        for (const opId of m.dsh_ops ?? []) {
          const op = this.dshOperations.get(opId);
          if (op) opMap.set(opId, annotateDshOpRuntime(op, runtimeContext));
        }
      }
      return {
        found: true,
        view: 'practice',
        layer: 'form',
        id: f.id,
        zhSummary: f.minimal_practice || f.summary,
        citationId: f.id,
        details: {
          title: f.title,
          zh: f.zh,
          source: f.source ?? '待核实',
          epistemic_status: f.epistemic_status ?? 'engineering_synthesis',
          prerequisites: f.summary,
          cost: f.attributes?.context_cost ?? 'medium',
          minimal_practice: f.minimal_practice || mechs.map((m) => `${m.zh || m.id}: ${m.minimal_practice}`).join('；'),
          failure_conditions: f.when_not_to_use,
          simplification: '只需借用其中一个机制时，不必搬入整套组织形态。',
          replaceable_roles: f.replaceable_roles ?? '可按任务规模合并或拆分为独立参与者。',
          information_visibility: f.information_visibility ?? '按最小必要范围共享输入与验收条件。',
          conflicting_practices: f.when_not_to_use,
          exit_conditions: f.exit_conditions ?? '核心结论达成或任务收尾后及时缩编/退出。',
          single_agent_fallback: f.single_agent_fallback ?? '单代理按清单自查，如实标注未引入额外参与者。',
          referenced_mechanisms: mechs.map((m) => ({ id: m.id, zh: m.zh, minimal_practice: m.minimal_practice })),
          possible_dsh_ops: [...opMap.values()],
        },
        reminder: '可只抽用其中一点或与自创做法组合；查阅资料不创建节点、不启动代理、不授予权限。',
      };
    }

    if (this.antipatterns.has(id)) {
      const ap = this.antipatterns.get(id);
      const counters = (ap.counter_mechanisms ?? []).map((mid) => this.mechanisms.get(mid)).filter(Boolean);
      return {
        found: true,
        view: 'practice',
        layer: 'antipattern',
        id: ap.id,
        zhSummary: `反模式「${ap.zh || ap.title}」：${ap.llm_manifestation || ap.mechanism}`,
        citationId: ap.id,
        details: {
          title: ap.title,
          zh: ap.zh,
          source: ap.source ?? '工程推演',
          epistemic_status: ap.epistemic_status ?? 'engineering_synthesis',
          early_warning_signs: ap.early_warning_signs ?? [],
          minimal_practice: counters.map((m) => `${m.id} (${m.zh}): ${m.minimal_practice}`).join('；'),
          exit_conditions: '早期信号消除并完成核验后即可撤回防护措施。',
          single_agent_fallback: '单代理按反模式早期信号逐项自查。',
          counter_mechanisms: counters.map((m) => ({ id: m.id, zh: m.zh, minimal_practice: m.minimal_practice })),
        },
        reminder: '查阅反模式仅供识别风险，不强制启动额外流程。',
      };
    }

    const entry = this.entries.get(id);
    if (entry) {
      return {
        found: true,
        view: 'practice',
        layer: 'article',
        id: entry.id,
        zhSummary: `${entry.title}：${(entry.sections._intro || entry.body).slice(0, 200)}`,
        citationId: entry.id,
        details: {
          title: entry.title,
          source: entry.sections['参考来源'] ?? 'author_synthesis',
          epistemic_status: entry.license_basis ?? 'original-synthesis',
          failure_conditions: findAntiPatternSection(entry.sections),
          exit_conditions: '达到验收条件或复杂度不再需要组织时退出。',
          single_agent_fallback: '简单任务可直接解答，无需套用完整模式。',
          neighbors: this.getNeighbors(id),
        },
        reminder: '可自由借鉴、拆分或跳过；允许直接用自然语言定义自创做法。',
      };
    }

    return { found: false, view: 'practice', id };
  }

  /**
   * Forward 3-layer trace: Organizational Form -> Mechanisms -> Executable DSH Operations.
   */
  traceFormToDsh(formId, { runtimeContext = null } = {}) {
    this.ensureLoaded();
    const form = this.forms.get(formId);
    if (!form) return { found: false, formId };
    const mechs = (form.mechanisms ?? []).map((id) => this.mechanisms.get(id)).filter(Boolean);
    const opSet = new Map();
    for (const m of mechs) {
      for (const opId of m.dsh_ops ?? []) {
        const op = this.dshOperations.get(opId);
        if (op) opSet.set(opId, annotateDshOpRuntime(op, runtimeContext));
      }
    }
    return {
      found: true,
      form,
      mechanisms: mechs,
      dshOperations: [...opSet.values()],
      reminder: '三层映射仅供探索参考，不强制采用。静态映射不代表当前宿主已授权或已启用。',
    };
  }

  /**
   * Reverse 3-layer trace: Executable DSH Operation -> Mechanisms -> Organizational Forms.
   */
  traceDshToForms(dshOpId, page = {}, { runtimeContext = null } = {}) {
    this.ensureLoaded();
    const op = this.dshOperations.get(dshOpId);
    if (!op) return { found: false, dshOpId };
    const matchedMechs = [...this.mechanisms.values()].filter((m) => (m.dsh_ops ?? []).includes(dshOpId));
    const mechIds = new Set(matchedMechs.map((m) => m.id));
    const matchedForms = [...this.forms.values()].filter((f) => (f.mechanisms ?? []).some((id) => mechIds.has(id)));
    return {
      found: true,
      dshOperation: annotateDshOpRuntime(op, runtimeContext),
      mechanisms: matchedMechs,
      ...pageOfForms(matchedForms, page),
    };
  }

  /**
   * Exploratory symptom/keyword -> Antipattern -> Counter-Mechanisms -> DSH Operations.
   */
  diagnoseAntipattern(query, { limit = 5, runtimeContext = null } = {}) {
    this.ensureLoaded();
    const matches = query
      ? this.layerIndex
          .search(query, {
            limit,
            filter: (item) => item._layer === 'antipattern',
          })
          .map((r) => r.item)
      : [...this.antipatterns.values()].slice(0, limit);

    return {
      totalAntipatterns: this.antipatterns.size,
      results: matches.map((ap) => {
        const counters = (ap.counter_mechanisms ?? []).map((id) => this.mechanisms.get(id)).filter(Boolean);
        const opIds = new Set(counters.flatMap((m) => m.dsh_ops ?? []));
        return {
          ...ap,
          resolved_counter_mechanisms: counters.map((m) => ({
            id: m.id,
            title: m.title,
            zh: m.zh,
            summary: m.summary,
            minimal_practice: m.minimal_practice,
          })),
          resolved_dsh_operations: [...opIds]
            .map((id) => annotateDshOpRuntime(this.dshOperations.get(id), runtimeContext))
            .filter(Boolean),
        };
      }),
    };
  }

  /**
   * Multi-dimensional exploratory filter over Layer-1 Organizational Forms.
   */
  filterForms(criteria = {}) {
    this.ensureLoaded();
    const out = [];
    for (const f of this.forms.values()) {
      if (criteria.discipline && f.discipline !== criteria.discipline) continue;
      if (criteria.epistemic_status && f.epistemic_status !== criteria.epistemic_status) continue;
      const a = f.attributes ?? {};
      if (criteria.centralization && a.centralization !== criteria.centralization) continue;
      if (criteria.autonomy && a.autonomy !== criteria.autonomy) continue;
      if (criteria.parallelism && a.parallelism !== criteria.parallelism) continue;
      if (criteria.context_cost && a.context_cost !== criteria.context_cost) continue;
      if (criteria.reversibility && a.reversibility !== criteria.reversibility) continue;
      out.push(f);
    }
    return pageOfForms(out, criteria);
  }

  getLayerStats() {
    this.ensureLoaded();
    return {
      markdownArticles: this.entries.size,
      forms: this.forms.size,
      mechanisms: this.mechanisms.size,
      dshOperations: this.dshOperations.size,
      antipatterns: this.antipatterns.size,
      totalItems: this.entries.size + this.forms.size + this.mechanisms.size + this.dshOperations.size + this.antipatterns.size,
    };
  }

  _rebuildIndex() {
    this.index.clear();
    for (const entry of this.entries.values()) {
      this.index.addDocument(
        entry.id,
        [
          { text: entry.title, weight: 3 },
          { text: entry.alt_labels.join(' '), weight: 2.5 },
          { text: entry.disciplines.join(' '), weight: 2 },
          { text: entry.related_capabilities.join(' '), weight: 1.5 },
          { text: entry.body, weight: 1 },
        ],
        entry
      );
    }
    this.index.build();
  }

  validate() {
    this.ensureLoaded();
    const errors = [];
    const seenDisciplines = new Set();

    for (const entry of this.entries.values()) {
      if (!entry.id) errors.push(`${entry.file}: missing id`);
      if (!entry.sections['参考来源']) errors.push(`${entry.file}: missing references`);
      if (!entry.title) errors.push(`${entry.file}: missing title`);
      if (!['pattern', 'anti-pattern', 'principle', 'case-study'].includes(entry.type)) {
        errors.push(`${entry.file}: invalid type '${entry.type}'`);
      }
      if (!entry.disciplines.length) errors.push(`${entry.file}: missing disciplines`);
      for (const d of entry.disciplines) seenDisciplines.add(d);

      if (!findAntiPatternSection(entry.sections)) {
        errors.push(`${entry.file}: missing '反适用条件与何时不组织' section`);
      }
    }

    // Validate 3-layer referential integrity
    for (const f of this.forms.values()) {
      for (const mid of f.mechanisms ?? []) {
        if (!this.mechanisms.has(mid)) errors.push(`form ${f.id}: unknown mechanism '${mid}'`);
      }
    }
    for (const m of this.mechanisms.values()) {
      for (const opId of m.dsh_ops ?? []) {
        if (!this.dshOperations.has(opId)) errors.push(`mechanism ${m.id}: unknown dsh_op '${opId}'`);
      }
      if (!m.minimal_practice || !m.failure_conditions || !m.simplification) {
        errors.push(`mechanism ${m.id}: missing minimal_practice/failure_conditions/simplification`);
      }
    }
    for (const m of this.mechanisms.values()) {
      for (const id of m.counters ?? []) {
        if (!this.antipatterns.has(id)) errors.push(m.id + ' refers to missing antipattern ' + id);
      }
    }
    for (const ap of this.antipatterns.values()) {
      for (const mid of ap.counter_mechanisms ?? []) {
        if (!this.mechanisms.has(mid)) errors.push(`antipattern ${ap.id}: unknown counter_mechanism '${mid}'`);
      }
    }

    const missingDisciplines = REQUIRED_DISCIPLINES.filter((d) => !seenDisciplines.has(d));
    return {
      ok: errors.length === 0 && missingDisciplines.length === 0,
      entryCount: this.entries.size,
      layerStats: this.getLayerStats(),
      coveredDisciplines: [...seenDisciplines],
      missingDisciplines,
      errors,
    };
  }

  search({ query = '', discipline = null, type = null, layer = null, offset = 0, limit = 6, runtimeContext = null } = {}) {
    this.ensureLoaded();
    if (layer) {
      if (!['form', 'mechanism', 'dsh_operation', 'antipattern', 'all'].includes(layer)) {
        return { ok: false, code: 'UNKNOWN_LAYER', found: false, entries: [], results: [] };
      }
      const page = this.layerIndex.searchPage(query, {
        offset,
        limit: Math.min(20, Math.max(1, Math.trunc(limit))),
        filter: (item) => (layer === 'all' || item._layer === layer) && (!discipline || item.discipline === discipline),
      });
      return {
        layer,
        totalEntries: this.layerIndex.docs.size,
        found: page.totalMatched > 0,
        totalMatched: page.totalMatched,
        returned: page.returned,
        nextOffset: page.nextOffset,
        hasMore: page.hasMore,
        reminder: '这些是启发资料。静态映射不代表当前宿主已授权或已启用，需查当前代理的实际声明。',
        results: page.items.map(({ item, score }) =>
          item._layer === 'dsh_operation'
            ? { ...annotateDshOpRuntime(item, runtimeContext), score }
            : { ...item, score }
        ),
      };
    }

    const filter = (entry) => {
      if (discipline && !entry.disciplines.includes(discipline)) return false;
      if (type && entry.type !== type) return false;
      return true;
    };

    const hits = query
      ? this.index.search(query, { limit, filter }).map((r) => ({
          id: r.item.id,
          title: r.item.title,
          type: r.item.type,
          disciplines: r.item.disciplines,
          score: r.score,
          when_not_to_organize: findAntiPatternSection(r.item.sections).slice(0, 240),
        }))
      : [...this.entries.values()]
          .filter(filter)
          .slice(0, limit)
          .map((e) => ({
            id: e.id,
            title: e.title,
            type: e.type,
            disciplines: e.disciplines,
            when_not_to_organize: findAntiPatternSection(e.sections).slice(0, 240),
          }));

    return {
      totalEntries: this.entries.size,
      layerStats: this.getLayerStats(),
      returned: hits.length,
      reminder: '组织知识库仅供参考与启发，不构成强制工作流；简单问题可直接解答。',
      results: hits,
    };
  }

  getEntry(id, page = {}, { runtimeContext = null } = {}) {
    this.ensureLoaded();
    const entry = this.entries.get(id);
    if (entry) {
      return { found: true, ...entry, neighbors: this.getNeighbors(id) };
    }
    if (this.forms.has(id)) return { found: true, ...this.traceFormToDsh(id, { runtimeContext }) };
    if (this.mechanisms.has(id)) return { found: true, layer: 'mechanism', ...this.mechanisms.get(id) };
    if (this.dshOperations.has(id)) return { found: true, ...this.traceDshToForms(id, page, { runtimeContext }) };
    if (this.antipatterns.has(id)) return { found: true, layer: 'antipattern', ...this.antipatterns.get(id) };
    return { found: false, id };
  }

  query({
    query = '',
    id = null,
    view = null,
    discipline = null,
    type = null,
    layer = null,
    offset = 0,
    includeBody = false,
    includeGraph = true,
    limit = 6,
    runtimeContext = null,
  } = {}) {
    this.ensureLoaded();
    if (id && view === 'practice') {
      return this.getPracticeView(id, { runtimeContext });
    }
    if (id) {
      const entry = this.entries.get(id);
      if (entry) {
        const failKey = Object.keys(entry.sections).find((h) => h.includes('失败') || h.includes('风险'));
        return {
          found: true,
          totalEntries: this.entries.size,
          layerStats: this.getLayerStats(),
          entries: [
            {
              ...entry,
              references: entry.sections['参考来源'] ?? '',
              failures: failKey ? entry.sections[failKey] : '',
              when_not_to_use: findAntiPatternSection(entry.sections),
              evidence_grade_source: 'author_assessment',
              ...(includeGraph ? { neighbors: this.getNeighbors(id), related_graph: this.getNeighbors(id) } : {}),
            },
          ],
        };
      }
      const layered = this.getEntry(id, { offset, limit }, { runtimeContext });
      if (layered.found) return { ...layered, entries: [] };
      return { found: false, id, entries: [] };
    }
    if (layer) {
      return this.search({ query, discipline, layer, limit, offset, runtimeContext });
    }
    const filter = (entry) => {
      if (discipline && !entry.disciplines.includes(discipline)) return false;
      if (type && entry.type !== type) return false;
      return true;
    };
    const page = this.index.searchPage(query, { filter, offset, limit: Math.max(1, Math.min(20, Math.trunc(limit))) });
    const rawHits = page.items.map(({ item, score }) => ({ entry: item, score }));
    // Cross-index shortlist including forms/mechanisms/antipatterns with minimal_practice preview
    const related =
      query && !type && !offset ? this.search({ query, discipline, layer: 'all', limit: Math.min(limit, 4), runtimeContext }).results : [];
    return {
      found: page.totalMatched > 0 || related.length > 0,
      totalMatched: page.totalMatched,
      hasMore: page.hasMore,
      nextOffset: page.nextOffset,
      layeredSuggestions: related.map(({ id: rid, title, zh, _layer, minimal_practice, failure_conditions }) => ({
        id: rid,
        title,
        zh,
        layer: _layer,
        ...(minimal_practice ? { minimal_practice } : {}),
        ...(failure_conditions ? { failure_conditions } : {}),
      })),
      totalEntries: this.entries.size,
      layerStats: this.getLayerStats(),
      returned: rawHits.length,
      reminder: '组织知识库仅供参考与启发，不构成强制工作流；简单问题可直接解答。',
      entries: rawHits.map(({ entry, score }) => ({
        id: entry.id,
        title: entry.title,
        type: entry.type,
        disciplines: entry.disciplines,
        related_capabilities: entry.related_capabilities,
        evidence_grade: entry.evidence_grade,
        score,
        when_not_to_organize: findAntiPatternSection(entry.sections).slice(0, 280),
        ...(includeBody ? { body: entry.body, sections: entry.sections } : {}),
        ...(includeGraph ? { neighbors: this.getNeighbors(entry.id), related_graph: this.getNeighbors(entry.id) } : {}),
      })),
    };
  }
}

function pageOfForms(items, { offset = 0, limit = 6 } = {}) {
  const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  const size = Number.isSafeInteger(limit) ? Math.max(1, Math.min(20, limit)) : 6;
  const forms = items.slice(start, start + size);
  const end = start + forms.length;
  return { count: items.length, returned: forms.length, nextOffset: end < items.length ? end : null, forms };
}

/**
 * Multi-Disciplinary 3-Layer Organization Knowledge Space (GIH-DSH 3.0).
 * Supports lazy loading, deep Markdown+YAML articles across 9+ disciplines,
 * and structured 3-layer exploratory graphs:
 *   Layer 1 (Forms) <-> Layer 2 (Mechanisms) <-> Layer 3 (Executable DSH Operations)
 * plus a dedicated Antipattern & Failure Modes library.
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
      this.layerIndex.addDocument(f.id, [
        { text: f.id, weight: 3 },
        { text: f.zh, weight: 4 },
        { text: f.title, weight: 3 },
        { text: f.discipline, weight: 2 },
        { text: f.summary, weight: 1.5 },
        { text: f.when_not_to_use, weight: 1 },
      ], { ...f, _layer: 'form' });
    }
    for (const m of this.mechanisms.values()) {
      this.layerIndex.addDocument(m.id, [
        { text: m.id, weight: 3 },
        { text: m.zh, weight: 4 },
        { text: m.title, weight: 3 },
        { text: m.category, weight: 2 },
        { text: m.summary, weight: 1.5 },
      ], { ...m, _layer: 'mechanism' });
    }
    for (const op of this.dshOperations.values()) {
      this.layerIndex.addDocument(op.id, [
        { text: op.id, weight: 3 },
        { text: op.zh, weight: 4 },
        { text: op.title, weight: 3 },
        { text: op.seam, weight: 2 },
        { text: op.summary, weight: 1.5 },
      ], { ...op, _layer: 'dsh_operation' });
    }
    for (const ap of this.antipatterns.values()) {
      this.layerIndex.addDocument(ap.id, [
        { text: ap.id, weight: 3 },
        { text: ap.zh, weight: 4 },
        { text: ap.title, weight: 3 },
        { text: ap.mechanism, weight: 2 },
        { text: (ap.early_warning_signs ?? []).join(' '), weight: 2 },
        { text: ap.llm_manifestation ?? '', weight: 2 },
      ], { ...ap, _layer: 'antipattern' });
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
   * Forward 3-layer trace: Organizational Form -> Mechanisms -> Executable DSH Operations.
   */
  traceFormToDsh(formId) {
    this.ensureLoaded();
    const form = this.forms.get(formId);
    if (!form) return { found: false, formId };
    const mechs = (form.mechanisms ?? []).map((id) => this.mechanisms.get(id)).filter(Boolean);
    const opSet = new Map();
    for (const m of mechs) {
      for (const opId of m.dsh_ops ?? []) {
        const op = this.dshOperations.get(opId);
        if (op) opSet.set(opId, op);
      }
    }
    return {
      found: true,
      form,
      mechanisms: mechs,
      dshOperations: [...opSet.values()],
      reminder: '三层映射仅供探索参考，不强制采用。简单问题可直接解答。',
    };
  }

  /**
   * Reverse 3-layer trace: Executable DSH Operation -> Mechanisms -> Organizational Forms.
   */
  traceDshToForms(dshOpId, page={}) {
    this.ensureLoaded();
    const op = this.dshOperations.get(dshOpId);
    if (!op) return { found: false, dshOpId };
    const matchedMechs = [...this.mechanisms.values()].filter((m) => (m.dsh_ops ?? []).includes(dshOpId));
    const mechIds = new Set(matchedMechs.map((m) => m.id));
    const matchedForms = [...this.forms.values()].filter((f) => (f.mechanisms ?? []).some((id) => mechIds.has(id)));
    return {
      found: true,
      dshOperation: op,
      mechanisms: matchedMechs,
      ...pageOfForms(matchedForms,page),
    };
  }

  /**
   * Exploratory symptom/keyword -> Antipattern -> Counter-Mechanisms -> DSH Operations.
   */
  diagnoseAntipattern(query, { limit = 5 } = {}) {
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
          resolved_counter_mechanisms: counters.map((m) => ({ id: m.id, title: m.title, summary: m.summary })),
          resolved_dsh_operations: [...opIds].map((id) => this.dshOperations.get(id)).filter(Boolean),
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
    return pageOfForms(out,criteria);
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
    }
    for (const m of this.mechanisms.values()) {
      for (const id of m.counters ?? []) if (!this.antipatterns.has(id)) errors.push(m.id+' refers to missing antipattern '+id);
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

  search({ query = '', discipline = null, type = null, layer = null, offset = 0, limit = 6 } = {}) {
    this.ensureLoaded();
    if (layer) {
      if (!['form','mechanism','dsh_operation','antipattern','all'].includes(layer)) {
        return {ok:false, code:'UNKNOWN_LAYER', found:false, entries:[], results:[]};
      }
      const page = this.layerIndex.searchPage(query, {
        offset, limit: Math.min(20,Math.max(1,Math.trunc(limit))),
        filter: item => (layer === 'all' || item._layer === layer) && (!discipline || item.discipline === discipline),
      });
      return {
        layer, totalEntries:this.layerIndex.docs.size, found:page.totalMatched>0,
        totalMatched:page.totalMatched, returned:page.returned, nextOffset:page.nextOffset, hasMore:page.hasMore,
        reminder:'这些是启发资料。route 仅说明可能的接口，需查当前代理的实际声明。host_unverified 表示未核实。',
        results:page.items.map(({item,score})=>({...item,score})),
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

  getEntry(id, page={}) {
    this.ensureLoaded();
    const entry = this.entries.get(id);
    if (entry) {
      return { found: true, ...entry, neighbors: this.getNeighbors(id) };
    }
    if (this.forms.has(id)) return { found: true, ...this.traceFormToDsh(id) };
    if (this.mechanisms.has(id)) return { found: true, layer: 'mechanism', ...this.mechanisms.get(id) };
    if (this.dshOperations.has(id)) return { found: true, ...this.traceDshToForms(id,page) };
    if (this.antipatterns.has(id)) return { found: true, layer: 'antipattern', ...this.antipatterns.get(id) };
    return { found: false, id };
  }

  query({ query = '', id = null, discipline = null, type = null, layer = null, offset = 0, includeBody = false, includeGraph = true, limit = 6 } = {}) {
    this.ensureLoaded();
    if (id) {
      const entry = this.entries.get(id);
      if (entry) {
        const failKey = Object.keys(entry.sections).find((h) => h.includes('失败') || h.includes('风险'));
        return {
          found: true,
          totalEntries: this.entries.size,
          layerStats: this.getLayerStats(),
          entries: [{
            ...entry,
            references: entry.sections['参考来源'] ?? '',
            failures: failKey ? entry.sections[failKey] : '',
            when_not_to_use: findAntiPatternSection(entry.sections),
            evidence_grade_source: 'author_assessment',
            ...(includeGraph ? { neighbors: this.getNeighbors(id), related_graph: this.getNeighbors(id) } : {}),
          }],
        };
      }
      const layered = this.getEntry(id,{offset,limit});
      if (layered.found) return { ...layered, entries: [] };
      return { found: false, id, entries: [] };
    }
    if (layer) {
      return this.search({ query, discipline, layer, limit, offset });
    }
    const filter = (entry) => {
      if (discipline && !entry.disciplines.includes(discipline)) return false;
      if (type && entry.type !== type) return false;
      return true;
    };
    const page = this.index.searchPage(query, { filter, offset, limit: Math.max(1,Math.min(20,Math.trunc(limit))) });
    const rawHits = page.items.map(({item,score})=>({entry:item,score}));
    // Keep article hits stable; offer a short cross-index shortlist without loading bodies.
    const related = query && !type && !offset ? this.search({query,discipline,layer:'all',limit:Math.min(limit,3)}).results : [];
    return {
      found: page.totalMatched>0 || related.length>0,
      totalMatched: page.totalMatched, hasMore:page.hasMore, nextOffset:page.nextOffset,
      layeredSuggestions:related.map(({id,title,zh,_layer})=>({id,title,zh,layer:_layer})),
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

function pageOfForms(items, {offset=0,limit=6}={}) {
  const start = Number.isSafeInteger(offset) && offset>=0 ? offset : 0;
  const size = Number.isSafeInteger(limit) ? Math.max(1,Math.min(20,limit)) : 6;
  const forms = items.slice(start,start+size);
  const end = start+forms.length;
  return {count:items.length, returned:forms.length, nextOffset:end<items.length?end:null, forms};
}

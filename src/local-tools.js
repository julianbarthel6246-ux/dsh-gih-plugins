// Pure-compute, zero-I/O local capability providers for real discovery, composition,
// inspection, and withdrawal. User text stays data: no filesystem writes, no network,
// no arbitrary model-generated code execution, and no external credentials.
import { validateValueAgainstSchema } from './composition-checker.js';

import { parseCsv } from './csv.js';

const providerHosts = new WeakMap();

function providerHostKey(ctx) {
  let f = ctx?.fiber;
  while (f && Object.hasOwn(f, 'parent') && f.parent?.fiber && f.parent.fiber !== f) {
    f = f.parent.fiber;
  }
  return f ?? ctx;
}

export function attachLocalProviderHost(ctx, host) {
  const root = providerHostKey(ctx);
  if (!root || typeof root !== 'object') return () => {};
  providerHosts.set(root, host);
  return () => {
    if (providerHosts.get(root) === host) providerHosts.delete(root);
  };
}

/**
 * Maintainer-controlled runtime registration for local pure-compute providers.
 * Models cannot invoke this API directly.
 */
export function registerLocalProvider(ctx, toolDef) {
  const host = providerHosts.get(providerHostKey(ctx));
  if (!host) {
    throw new Error('No GIH-DSH provider host attached to this Cordis context.');
  }
  return host.register(toolDef);
}

function runtimeConstraintError(fieldPath, expectedType, actualType, message) {
  const err = new TypeError(message);
  err.gihDiagnostic = {
    stage: 'execute',
    code: 'RUNTIME_CONSTRAINT_VIOLATION',
    fieldPath,
    expectedType,
    actualType,
    retryable: true,
    executed: true,
  };
  return err;
}

const UNIT_FACTORS = {
  // length -> meter
  mm: { group: 'length', factor: 0.001 },
  cm: { group: 'length', factor: 0.01 },
  m: { group: 'length', factor: 1 },
  km: { group: 'length', factor: 1000 },
  in: { group: 'length', factor: 0.0254 },
  ft: { group: 'length', factor: 0.3048 },
  mi: { group: 'length', factor: 1609.344 },
  // mass -> gram
  mg: { group: 'mass', factor: 0.001 },
  g: { group: 'mass', factor: 1 },
  kg: { group: 'mass', factor: 1000 },
  lb: { group: 'mass', factor: 453.59237 },
  oz: { group: 'mass', factor: 28.349523125 },
  // data -> bytes
  B: { group: 'data', factor: 1 },
  KB: { group: 'data', factor: 1024 },
  MB: { group: 'data', factor: 1024 ** 2 },
  GB: { group: 'data', factor: 1024 ** 3 },
  TB: { group: 'data', factor: 1024 ** 4 },
  // time -> seconds
  ms: { group: 'time', factor: 0.001 },
  s: { group: 'time', factor: 1 },
  min: { group: 'time', factor: 60 },
  h: { group: 'time', factor: 3600 },
  d: { group: 'time', factor: 86400 },
};

function inferValueSchema(val) {
  if (val === null) return { type: 'null' };
  if (Array.isArray(val)) {
    return { type: 'array', items: val.length ? inferValueSchema(val[0]) : { type: 'json' } };
  }
  const t = typeof val;
  if (t === 'number') return { type: Number.isInteger(val) ? 'integer' : 'number' };
  if (t === 'string' || t === 'boolean') return { type: t };
  if (t === 'object') {
    const properties = {};
    const required = Object.keys(val).sort();
    for (const k of required) properties[k] = inferValueSchema(val[k]);
    return { type: 'object', properties, required };
  }
  return { type: 'json' };
}

// The Native parameter DSL cannot express numeric bounds. Share this pure check
// between preview and dispatch. Never call a provider to validate its arguments.
export function invalidQueryLimit(input) {
  return input?.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1);
}

export const optionalTools = [
  {
    name: 'gih_tokenize',
    applicability: '英文空格分词、单词切分、转小写。',
    limitations: '按空白切分，不识别中文词界。',
    version: '1.0.0',
    domain: '基础操作',
    description: '文本分词。按空白切分 input.text，转小写，返回 {words: string[]}。不做中文分词。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        description: '最多 16000 个 UTF-16 编码单元',
        properties: { text: { type: 'string', required: true } },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['words'],
      additionalProperties: false,
      properties: { words: { type: 'array', items: { type: 'string' } } },
    },
    runtimeConstraints: [
      'input.text.length <= 16000 (UTF-16 code units)',
      'output validated at runtime against { words: string[] } (additionalProperties: false)',
    ],
    examples: [{ input: { text: 'One two one' } }],
    counterexamples: [{ input: { text: '武汉理工大学' }, issue: '按空白切分中文无空格短语会得到单元素数组 ["武汉理工大学"]，不识别中文词界', fix: '仅用于空格分隔文本；中文需先自行切分或改用数组输入工具' }, { input: { words: ['a'] }, issue: '传入 words 而非 text 会触发参数校验失败', fix: '将文本放在 input.text 中' }],
    async execute({ input }) {
      if (typeof input?.text !== 'string' || input.text.length > 16000) {
        throw runtimeConstraintError('input.text', 'string(max 16000)', typeof input?.text, 'input.text: string, max 16000');
      }
      return { words: input.text.toLowerCase().split(/\s+/u).filter(Boolean) };
    },
  },
  {
    name: 'gih_word_stats',
    applicability: '统计词数和去重词数，了解词汇量。',
    limitations: '只返回总词数和不同词数，不返回每个词的频次。',
    version: '1.0.0',
    domain: '基础操作',
    description: '词频概览。读取 input.words 字符串数组，只返回总数 total 与不同词数 unique。区分大小写。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        description: '最多 16000 项',
        properties: { words: { type: 'array', items: { type: 'string' }, required: true } },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['total', 'unique'],
      additionalProperties: false,
      properties: {
        total: { type: 'integer', minimum: 0 },
        unique: { type: 'integer', minimum: 0 },
      },
    },
    runtimeConstraints: [
      'input.words.length <= 16000',
      'output validated at runtime against { total: integer>=0, unique: integer>=0 } (additionalProperties: false)',
    ],
    examples: [{ input: { words: ['one', 'two', 'one'] } }],
    counterexamples: [{ input: { text: 'one two' }, issue: '缺少 input.words 字符串数组', fix: '先通过 gih_tokenize 切分文本，或直接传入 { input: { words: ["one", "two"] } }' }, { input: { words: ['Red', 'red'] }, issue: '区分大小写，会统计为 unique=2', fix: '如需忽略大小写，先统一转小写或前置 gih_tokenize' }],
    async execute({ input }) {
      const words = input?.words;
      if (!Array.isArray(words) || words.length > 16000 || !words.every((w) => typeof w === 'string')) {
        throw runtimeConstraintError('input.words', 'string[](max 16000)', Array.isArray(words) ? 'array' : typeof words, 'input.words: string[], max 16000 items');
      }
      return { total: words.length, unique: new Set(words).size };
    },
  },
  {
    name: 'gih_math_stats',
    applicability: '对数值数组求和、汇总、核对总分，计算平均数、平均值、中位数和标准差。',
    limitations: '不读取文件。先把表格列整理为数值数组。',
    version: '1.0.0',
    domain: '数学计算',
    description: '纯计算描述统计。输入数值数组 input.values，返回 count, sum, mean, median, min, max, stdDev, p95。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: { values: { type: 'array', items: { type: 'number' }, required: true } },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['count', 'sum', 'mean', 'median', 'min', 'max', 'stdDev', 'p95'],
      additionalProperties: false,
      properties: {
        count: { type: 'integer', minimum: 1 },
        sum: { type: 'number' },
        mean: { type: 'number' },
        median: { type: 'number' },
        min: { type: 'number' },
        max: { type: 'number' },
        stdDev: { type: 'number' },
        p95: { type: 'number' },
      },
    },
    runtimeConstraints: ['1 <= input.values.length <= 100000', 'all values must be finite numbers'],
    examples: [{ input: { values: [2, 4, 4, 4, 5, 5, 7, 9] } }],
    counterexamples: [{ input: { values: [] }, issue: '空数组无法计算统计量', fix: '至少传入 1 个有限数值' }, { input: { values: ['10', '20'] }, issue: '元素为字符串而非数字', fix: '先转换为 number 数组' }],
    async execute({ input }) {
      const vals = input?.values;
      if (!Array.isArray(vals) || !vals.length || vals.length > 100000 || !vals.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        throw runtimeConstraintError('input.values', 'number[](1..100000)', typeof vals, 'input.values must be a non-empty finite number array');
      }
      const sorted = [...vals].sort((a, b) => a - b);
      const count = sorted.length;
      const sum = sorted.reduce((a, b) => a + b, 0);
      const mean = sum / count;
      const mid = Math.floor(count / 2);
      const median = count % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / count;
      if (!Number.isFinite(sum) || !Number.isFinite(mean) || !Number.isFinite(variance)) {
        throw runtimeConstraintError('input.values', 'finite-sum number[]', 'overflow', 'Numeric overflow while computing statistics');
      }
      const p95 = sorted[Math.min(count - 1, Math.floor(0.95 * (count - 1)))];
      return {
        count,
        sum: Number(sum.toFixed(6)),
        mean: Number(mean.toFixed(6)),
        median: Number(median.toFixed(6)),
        min: sorted[0],
        max: sorted[count - 1],
        stdDev: Number(Math.sqrt(variance).toFixed(6)),
        p95,
      };
    },
  },
  {
    name: 'gih_unit_convert',
    applicability: '摄氏度、华氏度、开尔文等温度转换，以及长度、时间、质量和存储容量换算。',
    limitations: '仅支持同类单位之间的换算。',
    version: '1.0.0',
    domain: '数学计算',
    description: '精确单位换算。支持长度(mm/cm/m/km/in/ft/mi)、质量(mg/g/kg/lb/oz)、存储(B/KB/MB/GB/TB)、时间(ms/s/min/h/d)及温度(C/F/K)。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          value: { type: 'number', required: true },
          from: { type: 'string', required: true },
          to: { type: 'string', required: true },
        },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['value', 'unit', 'group'],
      additionalProperties: false,
      properties: {
        value: { type: 'number' },
        unit: { type: 'string' },
        group: { type: 'string' },
      },
    },
    runtimeConstraints: ['from and to must belong to the same physical dimension'],
    examples: [{ input: { value: 100, from: 'C', to: 'F' } }],
    counterexamples: [{ input: { value: 10, from: 'kg', to: 'm' }, issue: '质量与长度属于不同物理量纲，无法换算', fix: '确保 from 与 to 属于同一量纲（长度/质量/存储/时间/温度）' }],
    async execute({ input }) {
      const { value, from, to } = input ?? {};
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw runtimeConstraintError('input.value', 'number', typeof value, 'input.value must be a finite number');
      }
      if (['C', 'F', 'K'].includes(from) && ['C', 'F', 'K'].includes(to)) {
        const c = from === 'C' ? value : from === 'F' ? ((value - 32) * 5) / 9 : value - 273.15;
        const out = to === 'C' ? c : to === 'F' ? (c * 9) / 5 + 32 : c + 273.15;
        if (!Number.isFinite(out)) {
          throw runtimeConstraintError('input.value', 'finite converted number', 'overflow', 'Unit conversion overflow');
        }
        return { value: Number(out.toFixed(6)), unit: to, group: 'temperature' };
      }
      const f = Object.hasOwn(UNIT_FACTORS, from) ? UNIT_FACTORS[from] : null;
      const t = Object.hasOwn(UNIT_FACTORS, to) ? UNIT_FACTORS[to] : null;
      if (!f || !t || f.group !== t.group) {
        throw runtimeConstraintError('input.from/to', 'compatible unit pair', `${from}->${to}`, `Incompatible or unsupported units: ${from} -> ${to}`);
      }
      const out = (value * f.factor) / t.factor;
      if (!Number.isFinite(out)) {
        throw runtimeConstraintError('input.value', 'finite converted number', 'overflow', 'Unit conversion overflow');
      }
      return { value: Number(out.toFixed(6)), unit: to, group: f.group };
    },
  },
  {
    name: 'gih_graph_analyze',
    applicability: '检查依赖关系、循环依赖、拓扑排序与最短路径。',
    limitations: '有向图的最短路径按边数计算。',
    version: '1.0.0',
    domain: '数学计算',
    description: '有向图算法。检测环路、计算拓扑排序、入度/出度及可选 BFS 最短路径。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          nodes: { type: 'array', items: { type: 'string' }, required: true },
          edges: { type: 'array', required: true },
          source: { type: 'string' },
          target: { type: 'string' },
        },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['hasCycle', 'topologicalOrder', 'nodeCount', 'edgeCount', 'shortestPath'],
      additionalProperties: false,
      properties: {
        hasCycle: { type: 'boolean' },
        topologicalOrder: { type: 'array', items: { type: 'string' } },
        nodeCount: { type: 'integer', minimum: 0 },
        edgeCount: { type: 'integer', minimum: 0 },
        shortestPath: { type: 'array', items: { type: 'string' } },
      },
    },
    runtimeConstraints: ['max 2000 nodes'],
    examples: [{ input: { nodes: ['a', 'b', 'c'], edges: [['a', 'b'], ['b', 'c']], source: 'a', target: 'c' } }],
    counterexamples: [{ input: { nodes: ['a', 'b'], edges: [['a', 'b'], ['b', 'a']] }, issue: '存在环路时 topologicalOrder 为空数组', fix: '先根据 hasCycle=true 排查循环依赖' }],
    async execute({ input }) {
      const nodes = input?.nodes ?? [];
      const edges = input?.edges ?? [];
      if (!Array.isArray(nodes) || nodes.length > 2000) {
        throw runtimeConstraintError('input.nodes', 'string[](<=2000)', typeof nodes, 'Invalid nodes array');
      }
      if (!Array.isArray(edges)) {
        throw runtimeConstraintError('input.edges', 'array', typeof edges, 'Invalid edges array');
      }
      const uniqueNodes = [...new Set(nodes)];
      const adj = new Map(uniqueNodes.map((n) => [n, []]));
      const indeg = new Map(uniqueNodes.map((n) => [n, 0]));
      let acceptedEdgeCount = 0;
      for (const e of edges) {
        const [u, v] = Array.isArray(e) ? e : [e?.from, e?.to];
        if (!adj.has(u) || !adj.has(v)) continue;
        adj.get(u).push(v);
        indeg.set(v, (indeg.get(v) ?? 0) + 1);
        acceptedEdgeCount += 1;
      }
      const q = uniqueNodes.filter((n) => indeg.get(n) === 0);
      const topo = [];
      const indegCopy = new Map(indeg);
      while (q.length) {
        const u = q.shift();
        topo.push(u);
        for (const v of adj.get(u)) {
          indegCopy.set(v, indegCopy.get(v) - 1);
          if (indegCopy.get(v) === 0) q.push(v);
        }
      }
      const hasCycle = topo.length !== uniqueNodes.length;
      let shortestPath = [];
      if (input.source && input.target && adj.has(input.source) && adj.has(input.target)) {
        const prev = new Map([[input.source, null]]);
        const bfs = [input.source];
        while (bfs.length) {
          const cur = bfs.shift();
          if (cur === input.target) break;
          for (const nxt of adj.get(cur)) {
            if (!prev.has(nxt)) {
              prev.set(nxt, cur);
              bfs.push(nxt);
            }
          }
        }
        if (prev.has(input.target)) {
          for (let c = input.target; c != null; c = prev.get(c)) shortestPath.push(c);
          shortestPath.reverse();
        }
      }
      return { hasCycle, topologicalOrder: hasCycle ? [] : topo, nodeCount: uniqueNodes.length, edgeCount: acceptedEdgeCount, shortestPath };
    },
  },
  {
    name: 'gih_json_query',
    applicability: '筛选表格记录、按列排序、选择字段、过滤 JSON 数组。',
    limitations: 'where 只支持字段相等，多个条件必须同时满足。',
    version: '1.0.1',
    domain: '数据科学',
    description: '声明式 JSON 数组查询（过滤、字段投影、排序、限制数量），零代码执行。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          rows: { type: 'array', required: true },
          where: { type: 'object', additionalProperties: true },
          select: { type: 'array', items: { type: 'string' } },
          sortBy: { type: 'string' },
          order: { type: 'string' },
          limit: { type: 'integer', description: 'Optional positive row limit (>= 1).' },
        },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['count', 'rows'],
      additionalProperties: false,
      properties: {
        count: { type: 'integer', minimum: 0 },
        rows: { type: 'array' },
      },
    },
    runtimeConstraints: ['rows.length <= 10000', 'input.limit, if supplied, must be a positive integer'],
    examples: [{ input: { rows: [{ k: 'a', v: 2 }, { k: 'b', v: 1 }], sortBy: 'v', order: 'asc' } }],
    counterexamples: [{ input: { rows: [{ a: 1 }], limit: 0 }, issue: 'input.limit 必须为正整数 (>= 1)', fix: '省略 limit 或传入 >= 1 的整数' }],
    async execute({ input }) {
      if (invalidQueryLimit(input)) {
        throw runtimeConstraintError('input.limit', 'integer>=1', typeof input.limit, 'input.limit must be a positive integer');
      }
      let rows = input?.rows;
      if (!Array.isArray(rows) || rows.length > 10000) {
        throw runtimeConstraintError('input.rows', 'array(<=10000)', typeof rows, 'input.rows must be an array (<=10000)');
      }
      if (input.where && typeof input.where === 'object') {
        rows = rows.filter((r) =>
          r && typeof r === 'object' && Object.entries(input.where).every(([k, v]) => Object.hasOwn(r, k) && r[k] === v)
        );
      }
      if (input.sortBy) {
        const dir = input.order === 'desc' ? -1 : 1;
        const isMissing = (v) => v === undefined || v === null || Number.isNaN(v);
        rows = [...rows].sort((a, b) => {
          const av = a && Object.hasOwn(a, input.sortBy) ? a[input.sortBy] : undefined;
          const bv = b && Object.hasOwn(b, input.sortBy) ? b[input.sortBy] : undefined;
          const am = isMissing(av);
          const bm = isMissing(bv);
          if (am && bm) return 0;
          if (am) return 1;
          if (bm) return -1;
          if (av === bv) return 0;
          return av > bv ? dir : av < bv ? -dir : String(av).localeCompare(String(bv)) * dir;
        });
      }
      if (Array.isArray(input.select) && input.select.length) {
        rows = rows.map((r) => Object.fromEntries(input.select.map((k) => [k, r?.[k]])));
      }
      if (input.limit !== undefined) {
        rows = rows.slice(0, input.limit);
      }
      return { count: rows.length, rows };
    },
  },
  {
    name: 'gih_csv_parse',
    applicability: '解析表格、成绩表和 CSV 文本，处理引号、换行与前导零。',
    limitations: '输入为带表头的文本，不读取 Excel 文件。',
    version: '1.1.0',
    domain: '数据科学',
    description: '解析带表头的 CSV，支持引号内换行。保留前导零。inferNumbers=false 保留所有文本，列数不齐或表头重复报错。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: { text: { type: 'string', required: true }, delimiter: { type: 'string' }, inferNumbers: {type:'boolean'} },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['headers', 'rowCount', 'rows'],
      additionalProperties: false,
      properties: {
        headers: { type: 'array', items: { type: 'string' } },
        rowCount: { type: 'integer', minimum: 0 },
        rows: { type: 'array' },
      },
    },
    runtimeConstraints: ['input.text.length <= 200000'],
    examples: [{ input: { text: 'name,score\nalice,95\nbob,88' } }],
    counterexamples: [{ input: { text: 'id,amount\n001,60,extra' }, issue: '列数与表头不一致会报错', fix: '检查分隔符与引号转义，保证每行列数与表头一致' }],
    async execute({ input }) {
      const text = input?.text;
      if (typeof text !== 'string' || text.length > 200000) {
        throw runtimeConstraintError('input.text', 'string(<=200000)', typeof text, 'input.text must be a string <= 200000 chars');
      }
      return parseCsv(text, input.delimiter, input.inferNumbers);
    },
  },
  {
    name: 'gih_schema_infer',
    applicability: '从样例数据推断字段类型和 JSON 结构。',
    limitations: '单个样例无法证明字段必填，数组只参考首项。',
    version: '1.0.1',
    domain: '数据科学',
    description: '从 JSON 示例值自动推断基础 JSON Schema（对象、数组、标量与 required 字段）。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: { sample: { type: 'json', required: true } },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['schema'],
      additionalProperties: false,
      properties: { schema: { type: 'object' } },
    },
    runtimeConstraints: ['pure structural inspection'],
    examples: [{ input: { sample: { id: 1, tags: ['a'] } } }],
    counterexamples: [{ input: { sample: [] }, issue: '空数组无法推断元素结构，只能返回宽松 json 项', fix: '提供包含典型元素与字段的样例对象' }],
    async execute({ input }) {
      return { schema: inferValueSchema(input?.sample) };
    },
  },
  {
    name: 'gih_markdown_outline',
    applicability: '提取 Markdown 标题、目录和文档结构。',
    limitations: '仅做静态文本分析。',
    version: '1.0.0',
    domain: '基础操作',
    description: '解析 Markdown 文档大纲：提取各级标题、代码块语言及链接数量。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: { text: { type: 'string', required: true } },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['headings', 'codeLanguages', 'linkCount'],
      additionalProperties: false,
      properties: {
        headings: { type: 'array' },
        codeLanguages: { type: 'array', items: { type: 'string' } },
        linkCount: { type: 'integer', minimum: 0 },
      },
    },
    runtimeConstraints: ['input.text.length <= 200000'],
    examples: [{ input: { text: '# Title\n## Section\n[Docs](https://example.com)' } }],
    counterexamples: [{ input: { text: 123 }, issue: 'input.text 必须为字符串', fix: '传入 Markdown 文本字符串' }],
    async execute({ input }) {
      const text = input?.text;
      if (typeof text !== 'string' || text.length > 200000) {
        throw runtimeConstraintError('input.text', 'string(<=200000)', typeof text, 'Invalid markdown text');
      }
      const headings = [];
      const codeLangs = new Set();
      let inCode = false;
      let linkCount = 0;
      for (const line of text.split(/\r?\n/)) {
        const fence = line.match(/^```([a-zA-Z0-9_-]*)/);
        if (fence) {
          if (!inCode && fence[1]) codeLangs.add(fence[1]);
          inCode = !inCode;
          continue;
        }
        if (inCode) continue;
        const h = line.match(/^(#{1,6})\s+(.+)$/);
        if (h) headings.push({ level: h[1].length, text: h[2].trim() });
        const lineLinks = line.match(/\[[^\]]+\]\([^)]+\)/g);
        if (lineLinks) linkCount += lineLinks.length;
      }
      return { headings, codeLanguages: [...codeLangs], linkCount };
    },
  },
  {
    name: 'gih_text_diff',
    applicability: '对比两份文档、比较文件内容的差异，定位增删。',
    limitations: '按行比较，不做语义判断。',
    version: '1.0.0',
    domain: '基础操作',
    description: '行级文本差异对比，返回新增、删除与未变更行数及精简变更列表。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          before: { type: 'string', required: true },
          after: { type: 'string', required: true },
        },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['added', 'removed', 'unchanged', 'changes'],
      additionalProperties: false,
      properties: {
        added: { type: 'integer', minimum: 0 },
        removed: { type: 'integer', minimum: 0 },
        unchanged: { type: 'integer', minimum: 0 },
        changes: { type: 'array' },
      },
    },
    runtimeConstraints: ['each input <= 100000 chars'],
    examples: [{ input: { before: 'a\nb', after: 'a\nc' } }],
    counterexamples: [{ input: { before: 'a' }, issue: '缺少必填字段 input.after', fix: '同时提供 input.before 与 input.after 字符串' }],
    async execute({ input }) {
      const rawBefore = input?.before;
      const rawAfter = input?.after;
      if (typeof rawBefore !== 'string' || rawBefore.length > 100000) {
        throw runtimeConstraintError('input.before', 'string(<=100000)', typeof rawBefore, 'Invalid before text');
      }
      if (typeof rawAfter !== 'string' || rawAfter.length > 100000) {
        throw runtimeConstraintError('input.after', 'string(<=100000)', typeof rawAfter, 'Invalid after text');
      }
      const before = rawBefore.split(/\r?\n/);
      const after = rawAfter.split(/\r?\n/);
      const afterCounts = new Map();
      for (const l of after) afterCounts.set(l, (afterCounts.get(l) ?? 0) + 1);
      const beforeCounts = new Map();
      for (const l of before) beforeCounts.set(l, (beforeCounts.get(l) ?? 0) + 1);
      const changes = [];
      let added = 0, removed = 0, unchanged = 0;
      for (const l of before) {
        const rem = afterCounts.get(l) ?? 0;
        if (rem > 0) {
          afterCounts.set(l, rem - 1);
          unchanged += 1;
        } else {
          removed += 1;
          changes.push({ op: '-', line: l });
        }
      }
      for (const l of after) {
        const rem = beforeCounts.get(l) ?? 0;
        if (rem > 0) {
          beforeCounts.set(l, rem - 1);
        } else {
          added += 1;
          changes.push({ op: '+', line: l });
        }
      }
      return { added, removed, unchanged, changes: changes.slice(0, 200) };
    },
  },
  {
    name: 'gih_code_inspect',
    applicability: '检查 JavaScript 和 TypeScript 源码中的函数、类与导入。',
    limitations: '词法估计，不能替代完整的语法分析。',
    version: '1.0.0',
    domain: '软件工程',
    description: '静态 JS/TS 代码结构分析：提取 imports、exports、函数/类符号及圈复杂度估算（零执行）。',
    parameters: {
      input: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: { code: { type: 'string', required: true } },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['imports', 'exports', 'symbols', 'lineCount', 'estimatedCyclomatic'],
      additionalProperties: false,
      properties: {
        imports: { type: 'array', items: { type: 'string' } },
        exports: { type: 'array', items: { type: 'string' } },
        symbols: { type: 'array', items: { type: 'string' } },
        lineCount: { type: 'integer', minimum: 0 },
        estimatedCyclomatic: { type: 'integer', minimum: 1 },
      },
    },
    runtimeConstraints: ['input.code.length <= 200000', 'static lexical analysis only (never evals code)'],
    examples: [{ input: { code: "import fs from 'node:fs';\nexport function run(x) { return x > 0 ? 1 : 0; }" } }],
    counterexamples: [{ input: { code: '' }, issue: '仅做静态词法统计，不验证运行时行为或类型正确性', fix: '需要语义检查时结合真实解析器或测试' }],
    async execute({ input }) {
      const code = input?.code;
      if (typeof code !== 'string' || code.length > 200000) {
        throw runtimeConstraintError('input.code', 'string(<=200000)', typeof code, 'Invalid code string');
      }
      const imports = [...code.matchAll(/import\s+(?:[\s\S]*?from\s+)?['"]([^'"]+)['"]/g)].map((m) => m[1]);
      const exports = [...code.matchAll(/export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z0-9_$]+)/g)].map((m) => m[1]);
      const symbols = [...new Set([...code.matchAll(/(?:function|class)\s+([A-Za-z0-9_$]+)/g)].map((m) => m[1]))];
      const branches = (code.match(/\b(if|else\s+if|for|while|case|catch)\b|\?\s*[^:?]+\s*:|&&|\|\|/g) ?? []).length;
      return {
        imports,
        exports,
        symbols,
        lineCount: code.length === 0 ? 0 : code.split(/\r?\n/).length,
        estimatedCyclomatic: 1 + branches,
      };
    },
  },
  {
    name: 'gih_host_introspect',
    applicability: '查看进程内存、CPU 耗时和运行时长。',
    limitations: '仅报告当前进程的测量值。',
    version: '1.0.0',
    domain: '环境感知',
    description: '读取当前 Node 进程真实测量的内存/CPU/运行时间指标（明确标注 measurementSource=measured）。',
    parameters: {
      input: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
    },
    outputSchema: {
      type: 'object',
      required: ['measurementSource', 'nodeVersion', 'platform', 'rssMB', 'heapUsedMB', 'heapTotalMB', 'uptimeSec'],
      additionalProperties: false,
      properties: {
        measurementSource: { type: 'string' },
        nodeVersion: { type: 'string' },
        platform: { type: 'string' },
        rssMB: { type: 'number' },
        heapUsedMB: { type: 'number' },
        heapTotalMB: { type: 'number' },
        uptimeSec: { type: 'number' },
      },
    },
    runtimeConstraints: ['read-only process metrics; never leaks env vars or secrets'],
    examples: [{ input: {} }],
    counterexamples: [{ input: { secret: true }, issue: 'input 不允许额外属性（additionalProperties: false）', fix: '传入空对象 { input: {} }' }],
    async execute() {
      const mem = process.memoryUsage();
      return {
        measurementSource: 'measured',
        nodeVersion: process.version,
        platform: process.platform,
        rssMB: Number((mem.rss / 1048576).toFixed(2)),
        heapUsedMB: Number((mem.heapUsed / 1048576).toFixed(2)),
        heapTotalMB: Number((mem.heapTotal / 1048576).toFixed(2)),
        uptimeSec: Number(process.uptime().toFixed(2)),
      };
    },
  },
];

export function inputContract(parameters) {
  const properties = {};
  const required = [];
  for (const [name, { required: mandatory, ...schema }] of Object.entries(parameters)) {
    if (mandatory) required.push(name);
    // DSH's authoring type 'json' compiles to an unconstrained JSON value.
    // Presence is still checked by the parent object's required list.
    if (schema.type === 'json') delete schema.type;
    if (schema.type === 'object') {
      schema.additionalProperties ??= true;
      if (schema.properties) {
        const nested = inputContract(schema.properties);
        schema.properties = nested.properties;
        if (nested.required.length) schema.required = nested.required;
      }
    }
    properties[name] = schema;
  }
  return { type: 'object', properties, required, additionalProperties: true };
}

export function wrapLocalTool(tool) {
  if (!tool || typeof tool.name !== 'string' || !tool.name || typeof tool.execute !== 'function') {
    throw new TypeError('Local provider requires name, parameters, and execute()');
  }
  const outputSchema = tool.outputSchema ?? { type: 'object' };
  return {
    ...tool,
    version: tool.version ?? '1.0.0',
    outputSchema,
    runtimeConstraints: Array.isArray(tool.runtimeConstraints) ? [...tool.runtimeConstraints] : [],
    async execute(args, exec) {
      const out = await tool.execute(args, exec);
      const errs = validateValueAgainstSchema(outputSchema, out);
      if (errs.length) {
        const first = errs[0];
        const err = new TypeError(`Output contract violation at ${first.path}: expected ${first.expectedType}, got ${first.actualType}`);
        err.gihDiagnostic = {
          stage: 'output',
          code: 'OUTPUT_CONTRACT_VIOLATION',
          fieldPath: first.path,
          expectedType: first.expectedType,
          actualType: first.actualType,
          retryable: false,
          executed: true,
        };
        throw err;
      }
      return out;
    },
  };
}

export function registerOptionalTool(adapter, registry, tool, { replace = false } = {}) {
  if (!replace && registry.entries.has(tool.name)) {
    throw new Error('Duplicate optional tool: ' + tool.name);
  }
  const wrapped = wrapLocalTool(tool);
  const disposeAdapter = adapter.registerTool(wrapped);
  registry.register({
    id: wrapped.name,
    name: wrapped.name,
    version: wrapped.version,
    kind: 'local-tool',
    binding: 'optional',
    source: wrapped.source ?? '@gih-dsh/bundle',
    purpose: wrapped.description ?? '',
    applicability: wrapped.applicability ?? '',
    limitations: wrapped.limitations ?? '',
    domain: wrapped.domain ?? '基础操作',
    interface: {
      inputs: inputContract(wrapped.parameters ?? {}),
      outputs: wrapped.outputSchema,
    },
    runtimeConstraints: wrapped.runtimeConstraints,
    trust_tier: wrapped.trust_tier ?? 'T0-core',
    examples: wrapped.examples ?? [],
    counterexamples: wrapped.counterexamples ?? [],
    side_effects: 'compute-only',
    state: { installed: true, enabled: true, authorized: true, visible: false },
  });
  return () => {
    disposeAdapter();
    registry.unregister(wrapped.name);
  };
}

export function mountOptionalTools(adapter, registry, extraProviders = []) {
  for (const tool of optionalTools) {
    registerOptionalTool(adapter, registry, tool);
  }
  for (const tool of extraProviders) {
    registerOptionalTool(adapter, registry, tool);
  }
}

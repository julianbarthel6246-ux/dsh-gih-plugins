import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'exports');
mkdirSync(OUT, { recursive: true });

function readJson(relPath) {
  return JSON.parse(readFileSync(join(ROOT, relPath), 'utf8'));
}

function csvCell(value) {
  const s = value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function writeCsv(filePath, columns, rows) {
  const lines = [columns.join(',')];
  for (const row of rows) {
    lines.push(columns.map((c) => csvCell(row[c])).join(','));
  }
  writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

function writeJsonl(filePath, rows) {
  writeFileSync(filePath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function xmlEscape(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

const forms = readJson('knowledge/layers/forms.json').entries;
const mechanisms = readJson('knowledge/layers/mechanisms.json').entries;
const dshOps = readJson('knowledge/layers/dsh-operations.json').entries;
const antipatterns = readJson('knowledge/layers/antipatterns.json').entries;

// 1. JSONL exports
writeJsonl(join(OUT, 'org-forms.jsonl'), forms);
writeJsonl(join(OUT, 'org-mechanisms.jsonl'), mechanisms);
writeJsonl(join(OUT, 'dsh-operations.jsonl'), dshOps);
writeJsonl(join(OUT, 'org-antipatterns.jsonl'), antipatterns);

// 2. CSV exports
writeCsv(
  join(OUT, 'org-forms.csv'),
  ['id', 'title', 'zh', 'discipline', 'epistemic_status', 'summary', 'when_not_to_use', 'mechanisms', 'attributes', 'source'],
  forms
);
writeCsv(
  join(OUT, 'org-mechanisms.csv'),
  ['id', 'title', 'zh', 'category', 'summary', 'dsh_ops', 'counters'],
  mechanisms
);
writeCsv(
  join(OUT, 'dsh-operations.csv'),
  ['id', 'title', 'zh', 'binding', 'seam_scope', 'seam', 'kind', 'reversible', 'cost', 'summary'],
  dshOps
);
writeCsv(
  join(OUT, 'org-antipatterns.csv'),
  ['id', 'title', 'zh', 'discipline', 'origin', 'mechanism', 'early_warning_signs', 'llm_manifestation', 'counter_mechanisms', 'source_url'],
  antipatterns
);

// 3. GraphML export of the 3-layer organizational knowledge graph + antipattern edges
const nodes = [];
const edges = [];
for (const f of forms) {
  nodes.push({ id: f.id, layer: 'form', label: f.title, discipline: f.discipline });
  for (const m of f.mechanisms || []) edges.push({ source: f.id, target: m, relation: 'uses_mechanism' });
}
for (const m of mechanisms) {
  nodes.push({ id: m.id, layer: 'mechanism', label: m.title, discipline: m.category });
  for (const op of m.dsh_ops || []) edges.push({ source: m.id, target: op, relation: 'maps_to_operation' });
  for (const ap of m.counters || []) edges.push({ source: m.id, target: ap, relation: 'counters_antipattern' });
}
for (const op of dshOps) {
  nodes.push({ id: op.id, layer: 'dsh_operation', label: op.title, discipline: op.seam });
}
for (const ap of antipatterns) {
  nodes.push({ id: ap.id, layer: 'antipattern', label: ap.title, discipline: ap.discipline });
  for (const m of ap.counter_mechanisms || []) edges.push({ source: ap.id, target: m, relation: 'mitigated_by' });
}

const graphml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
  '  <key id="layer" for="node" attr.name="layer" attr.type="string"/>',
  '  <key id="label" for="node" attr.name="label" attr.type="string"/>',
  '  <key id="discipline" for="node" attr.name="discipline" attr.type="string"/>',
  '  <key id="relation" for="edge" attr.name="relation" attr.type="string"/>',
  '  <graph id="gih_dsh_org_knowledge" edgedefault="directed">',
  ...nodes.map(
    (n) =>
      `    <node id="${xmlEscape(n.id)}"><data key="layer">${xmlEscape(n.layer)}</data><data key="label">${xmlEscape(n.label)}</data><data key="discipline">${xmlEscape(n.discipline)}</data></node>`
  ),
  ...edges.map(
    (e, i) =>
      `    <edge id="e${i}" source="${xmlEscape(e.source)}" target="${xmlEscape(e.target)}"><data key="relation">${xmlEscape(e.relation)}</data></edge>`
  ),
  '  </graph>',
  '</graphml>',
  '',
].join('\n');
writeFileSync(join(OUT, 'org-knowledge.graphml'), graphml, 'utf8');

// 4. Optional research JSONL exports
const researchExports = [
  ['research/dsh-community-demand.json', 'items', 'dsh-community-demand.jsonl'],
  ['research/oss-harnesses.json', 'projects', 'oss-harnesses.jsonl'],
  ['research/academic-literature.json', 'works', 'academic-literature.jsonl'],
  ['research/contrarian-evidence.json', 'findings', 'contrarian-evidence.jsonl'],
  ['research/mechanism-migration-matrix.json', 'mappings', 'mechanism-migration-matrix.jsonl'],
];
for (const [src, key, dest] of researchExports) {
  if (existsSync(join(ROOT, src))) {
    const data = readJson(src);
    if (Array.isArray(data[key])) writeJsonl(join(OUT, dest), data[key]);
  }
}

// 5. SQLite export (using python3 sqlite3 if available)
const sqlitePath = join(OUT, 'knowledge.sqlite');
const pyScript = `
import json, sqlite3, os
root = ${JSON.stringify(ROOT)}
out_db = ${JSON.stringify(sqlitePath)}
if os.path.exists(out_db):
    os.remove(out_db)
conn = sqlite3.connect(out_db)
c = conn.cursor()
c.execute("CREATE TABLE forms (id TEXT PRIMARY KEY, title TEXT, discipline TEXT, epistemic_status TEXT, summary TEXT, when_not_to_use TEXT, mechanisms_json TEXT, attributes_json TEXT, source TEXT)")
c.execute("CREATE TABLE mechanisms (id TEXT PRIMARY KEY, title TEXT, category TEXT, summary TEXT, dsh_ops_json TEXT, counters_json TEXT)")
c.execute("CREATE TABLE dsh_operations (id TEXT PRIMARY KEY, title TEXT, seam TEXT, kind TEXT, reversible INTEGER, cost TEXT, summary TEXT)")
c.execute("CREATE TABLE antipatterns (id TEXT PRIMARY KEY, title TEXT, discipline TEXT, origin TEXT, mechanism TEXT, early_warning_signs_json TEXT, llm_manifestation TEXT, counter_mechanisms_json TEXT, source_url TEXT)")
c.execute("CREATE TABLE edges (source TEXT, target TEXT, relation TEXT)")
for r in json.load(open(os.path.join(root, 'knowledge/layers/forms.json')))['entries']:
    c.execute("INSERT INTO forms VALUES (?,?,?,?,?,?,?,?,?)", (r['id'], r['title'], r['discipline'], r['epistemic_status'], r['summary'], r['when_not_to_use'], json.dumps(r.get('mechanisms', [])), json.dumps(r.get('attributes', {})), r.get('source', '')))
    for m in r.get('mechanisms', []): c.execute("INSERT INTO edges VALUES (?,?,?)", (r['id'], m, 'uses_mechanism'))
for r in json.load(open(os.path.join(root, 'knowledge/layers/mechanisms.json')))['entries']:
    c.execute("INSERT INTO mechanisms VALUES (?,?,?,?,?,?)", (r['id'], r['title'], r['category'], r['summary'], json.dumps(r.get('dsh_ops', [])), json.dumps(r.get('counters', []))))
    for op in r.get('dsh_ops', []): c.execute("INSERT INTO edges VALUES (?,?,?)", (r['id'], op, 'maps_to_operation'))
    for ap in r.get('counters', []): c.execute("INSERT INTO edges VALUES (?,?,?)", (r['id'], ap, 'counters_antipattern'))
for r in json.load(open(os.path.join(root, 'knowledge/layers/dsh-operations.json')))['entries']:
    c.execute("INSERT INTO dsh_operations VALUES (?,?,?,?,?,?,?)", (r['id'], r['title'], r['seam'], r['kind'], 1 if r.get('reversible') else 0, r.get('cost', ''), r['summary']))
for r in json.load(open(os.path.join(root, 'knowledge/layers/antipatterns.json')))['entries']:
    c.execute("INSERT INTO antipatterns VALUES (?,?,?,?,?,?,?,?,?)", (r['id'], r['title'], r['discipline'], r['origin'], r['mechanism'], json.dumps(r.get('early_warning_signs', [])), r.get('llm_manifestation', ''), json.dumps(r.get('counter_mechanisms', [])), r.get('source_url', '')))
    for m in r.get('counter_mechanisms', []): c.execute("INSERT INTO edges VALUES (?,?,?)", (r['id'], m, 'mitigated_by'))
for table, name in [('forms','forms'),('mechanisms','mechanisms'),('antipatterns','antipatterns'),('dsh_operations','dsh-operations')]:
    for column in (['zh','binding','seam_scope'] if table=='dsh_operations' else ['zh']):
        c.execute(f"ALTER TABLE {table} ADD COLUMN {column} TEXT")
        for r in json.load(open(os.path.join(root, 'knowledge/layers', name+'.json'), encoding='utf8'))['entries']:
            c.execute(f"UPDATE {table} SET {column}=? WHERE id=?", (r.get(column), r["id"]))
conn.commit()
conn.close()
`;
const py = spawnSync('python3', ['-c', pyScript], { stdio: 'pipe', encoding: 'utf8' });
if (py.status !== null && py.status !== 0) throw new Error(py.stderr);
const sqliteStatus = py.status === 0 ? 'created' : `skipped (${py.error?.message || py.stderr.trim() || 'python3 unavailable'})`;

console.log(
  JSON.stringify(
    {
      ok: true,
      outDir: 'exports/',
      counts: { forms: forms.length, mechanisms: mechanisms.length, dshOps: dshOps.length, antipatterns: antipatterns.length, graphNodes: nodes.length, graphEdges: edges.length },
      formats: ['jsonl', 'csv', 'graphml', `sqlite:${sqliteStatus}`],
    },
    null,
    2
  )
);

/**
 * Full-Scale Asset Integrity Validator (v3.0.0-rc.2).
 * Validates capabilities catalog, model catalog, org knowledge entries & graph
 * referential integrity, 3-layer org knowledge & antipatterns cross-references,
 * 12 pure-compute local tools contracts, research JSON databases, MCP stack
 * presets, DSH Agent Skills, and Inspector HTML sync.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CapabilityRegistry } from '../src/capability-registry.js';
import { OrgKnowledgeSpace } from '../src/org-knowledge.js';
import { optionalTools } from '../src/local-tools.js';
import { validateCapabilityContract } from '../src/sdk.js';
import { DshEcosystemBridge } from '../integrations/dsh-ecosystem/ecosystem-bridge.js';
import { renderInspectorHtml, SAMPLE_SNAPSHOT } from '../client/inspector-renderer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

let failed = false;

// 1. Open Capability Catalog
const registry = new CapabilityRegistry();
registry.loadCatalogFile(join(ROOT, 'catalogs', 'open-capabilities.json'));
const caps = registry.list();
const domains = registry.getDomainsSummary();
console.log(`Capabilities loaded: ${caps.length} across ${domains.length} domains`);
if (caps.length < 200 || domains.length !== 16) {
  console.error('FAIL: Expected >=200 capabilities across 16 domains.');
  failed = true;
}

// 2. Model Capability Catalog
const modelCatalog = JSON.parse(readFileSync(join(ROOT, 'catalogs', 'model-capabilities.json'), 'utf8'));
const models = Array.isArray(modelCatalog.models) ? modelCatalog.models : [];
console.log(`Models loaded: ${models.length}`);
if (models.length < 20) {
  console.error('FAIL: Expected >=20 models in catalogs/model-capabilities.json.');
  failed = true;
}

// 3. Cross-Disciplinary Organization Knowledge + Graph Referential Integrity
const knowledge = new OrgKnowledgeSpace();
knowledge.loadDirectory(join(ROOT, 'knowledge'));
const kVal = knowledge.validate();
console.log(`Organization knowledge loaded: ${kVal.entryCount} across ${kVal.coveredDisciplines.length} disciplines`);
if (!kVal.ok || kVal.entryCount < 80) {
  console.error('FAIL: Organization knowledge validation failed:', kVal.errors, kVal.missingDisciplines);
  failed = true;
}

const graph = JSON.parse(readFileSync(join(ROOT, 'knowledge', 'graph.json'), 'utf8'));
const graphNodes = Array.isArray(graph.nodes) ? graph.nodes : [];
const graphEdges = Array.isArray(graph.edges) ? graph.edges : [];
console.log(`Knowledge graph loaded: ${graphNodes.length} nodes, ${graphEdges.length} edges`);
if (graphNodes.length < 80 || graphEdges.length < 100) {
  console.error('FAIL: Knowledge graph incomplete.');
  failed = true;
}

const graphNodeIds = new Set(graphNodes.map((n) => n.id));
const missingNodes = [...knowledge.entries.keys()].filter((k) => !graphNodeIds.has(k));
const missingRefs = [...knowledge.entries.values()].flatMap((x) => x.related_capabilities).filter((k) => !registry.get(k));
const badAlternatives = caps.flatMap((x) => x.alternatives).filter((k) => !registry.get(k));
if (graphNodeIds.size !== graphNodes.length || missingNodes.length || missingRefs.length || badAlternatives.length) {
  console.error('FAIL: duplicate nodes or unresolved graph/catalog references', { missingNodes, missingRefs, badAlternatives });
  failed = true;
}
console.log('Reference-only entries:', caps.filter((x) => x.binding === 'reference').length);
console.log('External requirements, not tool IDs:', caps.flatMap((c) => c.externalRequirements).length);
const danglingNodes = graphNodes.filter((n) => !knowledge.entries.has(n.id)).map((n) => n.id);
const danglingEdges = graphEdges.filter((e) => !graphNodeIds.has(e.source) || !graphNodeIds.has(e.target));
if (danglingNodes.length > 0 || danglingEdges.length > 0) {
  console.error(
    `FAIL: Knowledge graph referential integrity error (danglingNodes=${danglingNodes.length}, danglingEdges=${danglingEdges.length}).`
  );
  failed = true;
}

// 4. 3-Layer Org Knowledge & Antipattern Library Referential Integrity (v3.0)
const layersDir = join(ROOT, 'knowledge', 'layers');
const formsData = JSON.parse(readFileSync(join(layersDir, 'forms.json'), 'utf8'));
const mechsData = JSON.parse(readFileSync(join(layersDir, 'mechanisms.json'), 'utf8'));
const opsData = JSON.parse(readFileSync(join(layersDir, 'dsh-operations.json'), 'utf8'));
const apsData = JSON.parse(readFileSync(join(layersDir, 'antipatterns.json'), 'utf8'));
const forms = Array.isArray(formsData.entries) ? formsData.entries : [];
const mechs = Array.isArray(mechsData.entries) ? mechsData.entries : [];
const ops = Array.isArray(opsData.entries) ? opsData.entries : [];
const aps = Array.isArray(apsData.entries) ? apsData.entries : [];
const formIds = new Set(forms.map((x) => x.id));
const mechIds = new Set(mechs.map((x) => x.id));
const opIds = new Set(ops.map((x) => x.id));
const apIds = new Set(aps.map((x) => x.id));
console.log(`3-Layer org knowledge loaded: ${forms.length} forms, ${mechs.length} mechanisms, ${ops.length} DSH ops, ${aps.length} antipatterns`);
if (
  forms.length < 80 || mechs.length < 30 || ops.length < 30 || aps.length < 30 ||
  formIds.size !== forms.length || mechIds.size !== mechs.length || opIds.size !== ops.length || apIds.size !== aps.length
) {
  console.error('FAIL: 3-layer org knowledge counts or uniqueness check failed.');
  failed = true;
}
const badFormMechs = forms.flatMap((f) => (f.mechanisms ?? []).filter((m) => !mechIds.has(m)).map((m) => `${f.id}->${m}`));
const badMechOps = mechs.flatMap((m) => (m.dsh_ops ?? []).filter((o) => !opIds.has(o)).map((o) => `${m.id}->${o}`));
const badApMechs = aps.flatMap((a) => (a.counter_mechanisms ?? []).filter((m) => !mechIds.has(m)).map((m) => `${a.id}->${m}`));
if (badFormMechs.length || badMechOps.length || badApMechs.length) {
  console.error('FAIL: 3-layer org knowledge dangling references:', { badFormMechs, badMechOps, badApMechs });
  failed = true;
}

// 5. 12 Pure-Compute Local Tools Contract Check (v3.0)
const localTools = optionalTools;
const invalidLocalTools = [];
for (const tool of localTools) {
  const check = validateCapabilityContract(tool);
  if (!check.ok) invalidLocalTools.push({ name: tool.name, errors: check.errors });
}
console.log(`Pure-compute local tools verified: ${localTools.length} (errors: ${invalidLocalTools.length})`);
if (localTools.length < 12 || invalidLocalTools.length > 0) {
  console.error('FAIL: Local pure-compute tools contract validation failed:', invalidLocalTools);
  failed = true;
}

// 6. Research JSON Databases Integrity (v3.0)
const researchFiles = {
  'dsh-host-panorama.json': 'seams', 'oss-harnesses.json': 'projects',
  'academic-literature.json': 'works', 'contrarian-evidence.json': 'findings',
  'dsh-community-demand.json':'items', 'mechanism-migration-matrix.json':'mappings',
};
for (const [rf, key] of Object.entries(researchFiles)) {
  const data = JSON.parse(readFileSync(join(ROOT, 'research', rf), 'utf8'));
  const rows = data[key];
  const ids = rows.map(r=>r.id ?? r.seam ?? r.mechanism);
  if (!rows.length || (key !== 'seams' && data.count !== rows.length) ||
      !ids.every(Boolean) || new Set(ids).size !== rows.length) throw new Error('Invalid research inventory: '+rf);
  if (key==='works') {
    const ids = rows.map(r=>r.url.match(/arxiv\.org\/(?:pdf|abs)\/(\d+\.\d+)/)?.[1] ?? r.url);
    if (!ids.every(Boolean) || new Set(ids).size !== rows.length) throw new Error('Missing or repeated literature URL');
  }
}
for (const d of [formsData,mechsData,opsData,apsData]) {
  if (d.count !== d.entries.length || d.entries.some(e=>!e.zh?.trim())) throw new Error('Missing Chinese label or count mismatch: '+d.layer);
}
if (ops.some(o=>!['gih_interface','host_unverified','sdk_only','no_tool'].includes(o.binding))) {
  throw new Error('Unclassified operation');
}
console.log('Research inventories checked (structure only):',Object.keys(researchFiles).length);

// 7. MCP Stacks Presets & Transport Field Validation
const stacksData = JSON.parse(readFileSync(join(ROOT, 'integrations', 'mcp', 'presets', 'stacks.json'), 'utf8'));
const stackEntries = Object.entries(stacksData.stacks ?? {});
console.log(`MCP stacks loaded: ${stackEntries.length}`);
if (stackEntries.length < 12) {
  console.error('FAIL: Expected >=12 curated MCP stacks.');
  failed = true;
}

for (const [stackName, stack] of stackEntries) {
  const seenIds = new Set();
  for (const srv of stack.servers ?? []) {
    if (!srv.id || seenIds.has(srv.id)) {
      console.error(`FAIL: Duplicate or missing server id '${srv.id}' in MCP stack '${stackName}'.`);
      failed = true;
    }
    seenIds.add(srv.id);
    if (srv.transport === 'stdio' && !srv.command) {
      console.error(`FAIL: MCP stdio server '${srv.id}' in stack '${stackName}' missing command.`);
      failed = true;
    } else if (srv.transport === 'streamable-http' && !srv.url) {
      console.error(`FAIL: MCP streamable-http server '${srv.id}' in stack '${stackName}' missing url.`);
      failed = true;
    } else if (srv.transport !== 'stdio' && srv.transport !== 'streamable-http') {
      console.error(`FAIL: MCP server '${srv.id}' in stack '${stackName}' has invalid transport '${srv.transport}'.`);
      failed = true;
    }
  }
}

// 8. DSH Agent Skills
const eco = new DshEcosystemBridge();
const skillScan = eco.discoverLocalSkills(join(ROOT, 'skills'));
console.log(`Agent skills loaded: ${skillScan.skills.length} (errors: ${skillScan.invalid.length})`);
if (skillScan.skills.length < 10 || skillScan.invalid.length > 0) {
  console.error('FAIL: Skills validation failed:', skillScan.invalid);
  failed = true;
}

// 9. Inspector Static HTML Sync
const expectedHtml = renderInspectorHtml(SAMPLE_SNAPSHOT);
const actualHtml = readFileSync(join(ROOT, 'client', 'inspector.html'), 'utf8');
if (actualHtml !== expectedHtml) {
  console.error('FAIL: client/inspector.html is out of sync with renderInspectorHtml(SAMPLE_SNAPSHOT).');
  failed = true;
} else {
  console.log('Inspector HTML sync: OK');
}

if (failed) {
  process.exit(1);
}
console.log('ALL ASSET VALIDATIONS PASSED.');

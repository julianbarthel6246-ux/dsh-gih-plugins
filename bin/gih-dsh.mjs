#!/usr/bin/env node
/**
 * GIH-DSH Standalone CLI (Zero-Dependency ESM, v3.0.0).
 * Subcommands: discover, inspect, knowledge, mcp, sdk, doctor, status, help
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CapabilityRegistry } from '../src/capability-registry.js';
import { createGihRuntime } from '../src/index.js';
import { OrgKnowledgeSpace } from '../src/org-knowledge.js';
import { optionalTools } from '../src/local-tools.js';
import { checkHostCompatibility, generatePluginScaffold } from '../src/sdk.js';
import { McpBridge } from '../integrations/mcp/mcp-bridge.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, '..');
const PKG_MANIFEST = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'));
const PKG_VERSION = PKG_MANIFEST.version;

const VALUE_FLAGS = new Set([
  'domain',
  'kind',
  'limit',
  'depth',
  'discipline',
  'type',
  'layer',
  'offset',
  'id',
  'trace-form',
  'trace-dsh',
  'diagnose',
  'command',
  'args',
  'env',
  'transport',
  'url',
  'out',
  'description',
  'dsh-version',
]);

const VALID_DEPTHS = new Set(['summary', 'full', 'learning']);
const VALID_TRANSPORTS = new Set(['stdio', 'streamable-http']);

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  let afterDoubleDash = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (afterDoubleDash) {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      const key = arg.slice(2, eq);
      const val = arg.slice(eq + 1);
      if (VALUE_FLAGS.has(key) && val.length === 0) {
        throw new Error(`Flag --${key} requires a non-empty value.`);
      }
      flags[key] = val;
      continue;
    }
    const key = arg.slice(2);
    if (VALUE_FLAGS.has(key)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`Flag --${key} requires a value.`);
      }
      i += 1;
      flags[key] = next;
    } else {
      flags[key] = true;
    }
  }
  return { positionals, flags };
}

function parseLimit(raw, fallback) {
  if (raw === undefined) return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`Invalid --limit value '${raw}'. Expected a positive integer.`);
  }
  return num;
}

function parseCsv(raw) {
  return typeof raw === 'string'
    ? raw.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
}

function loadEnvironment() {
  const catalogPath = join(ROOT_DIR, 'catalogs', 'open-capabilities.json');
  const knowledgeDir = join(ROOT_DIR, 'knowledge');
  const layersDir = join(knowledgeDir, 'layers');
  const skillsDir = join(ROOT_DIR, 'skills');
  const profilesDir = join(ROOT_DIR, 'profiles');
  const researchDir = join(ROOT_DIR, 'research');
  const mcpPresetsPath = join(ROOT_DIR, 'integrations', 'mcp', 'presets', 'stacks.json');

  const registry = new CapabilityRegistry();
  const catalogCount = existsSync(catalogPath) ? registry.loadCatalogFile(catalogPath) : 0;

  const knowledge = new OrgKnowledgeSpace();
  const knowledgeCount = existsSync(knowledgeDir) ? knowledge.loadDirectory(knowledgeDir) : 0;
  if (existsSync(layersDir) && typeof knowledge.loadLayersDirectory === 'function') {
    knowledge.loadLayersDirectory(layersDir);
  }
  const knowledgeValidation = knowledge.validate();
  const layerStats = typeof knowledge.getLayerStats === 'function'
    ? knowledge.getLayerStats()
    : { forms: 0, mechanisms: 0, dshOperations: 0, antipatterns: 0 };

  const mcpBridge = new McpBridge();
  const localToolsCount = optionalTools.length;

  const skillsCount = existsSync(skillsDir)
    ? readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length
    : 0;
  const profilesCount = existsSync(profilesDir)
    ? readdirSync(profilesDir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.yml')).length
    : 0;
  const researchJsonCount = existsSync(researchDir)
    ? readdirSync(researchDir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.json')).length
    : 0;

  return {
    registry,
    knowledge,
    mcpBridge,
    mcpPresetsPath,
    counts: {
      catalogCount,
      domainCount: registry.getDomainsSummary().length,
      localToolsCount,
      knowledgeCount,
      layerForms: layerStats.forms ?? 0,
      layerMechanisms: layerStats.mechanisms ?? 0,
      layerDshOps: layerStats.dshOperations ?? 0,
      layerAntipatterns: layerStats.antipatterns ?? 0,
      totalKnowledgeItems:
        knowledgeCount +
        (layerStats.forms ?? 0) +
        (layerStats.mechanisms ?? 0) +
        (layerStats.dshOperations ?? 0) +
        (layerStats.antipatterns ?? 0),
      disciplineCount: knowledgeValidation.coveredDisciplines.length,
      skillsCount,
      profilesCount,
      researchJsonCount,
    },
    knowledgeValidation,
  };
}

function printHelp() {
  console.log(`GIH-DSH CLI (v${PKG_VERSION}) — Open Capability Environment & Self-Organization Toolkit

Usage:
  gih-dsh <command> [options]

Commands:
  discover <query> [--domain=...] [--kind=...] [--limit=N] [--json]
      Search built-ins and references offline. No live DSH session is inspected.

  inspect <capabilityId> [--depth=summary|full|learning] [--json]
      Inspect a capability contract, semantics, and optional learning packet.

  knowledge <query> [--layer=form|mechanism|dsh_operation|antipattern|all] [--id=...] [--discipline=...] [--type=...] [--limit=N] [--json]
  knowledge --trace-form=<formId> [--json]
  knowledge --trace-dsh=<dshOpId> [--json]
  knowledge --diagnose=<symptom> [--limit=N] [--json]
      Query multi-disciplinary organization knowledge, 3-layer graph, or antipatterns.

  mcp list [--json]
      List curated MCP stack presets.

  mcp generate <serverId> --command=<cmd> [--args=a,b] [--env=KEY1,KEY2] [--transport=stdio|streamable-http] [--url=...] [--json]
      Generate a DSH-compatible MCP bundle manifest.

  sdk check-host [--dsh-version=0.4.0-rc.2] [--json]
      Verify Node.js and DSH host version compatibility.

  sdk scaffold <pluginName> --out=<dir> [--description=...] [--json]
      Generate a ready-to-use DSH plugin scaffold.

  doctor [--json]
      Run static asset health checks across Node, catalog, 3-layer knowledge, local tools, skills, profiles, and research DBs.

  status [--json]
      Print full environment overview.

  help
      Show this help message.`);
}

function runDiscover(env, positionals, flags) {
  const query = positionals.join(' ').trim();
  const result = env.awareness.discover({
    query,
    domain: flags.domain || undefined,
    kind: flags.kind || undefined,
    limit: parseLimit(flags.limit, 8),
  });

  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`Matched ${result.totalMatched} capabilities for "${query}":`);
  for (const cap of result.capabilities) {
    console.log(`  - ${cap.id} [${cap.domain} | ${cap.kind}] (score=${cap.score.toFixed(2)})`);
    if (cap.purpose) console.log(`    ${cap.purpose}`);
  }
}

function runInspect(env, positionals, flags) {
  const capabilityId = positionals[0];
  if (!capabilityId) {
    throw new Error('inspect requires a <capabilityId>.');
  }
  const depth = flags.depth ?? 'full';
  if (!VALID_DEPTHS.has(depth)) {
    throw new Error(`Invalid --depth value '${depth}'. Expected one of: summary, full, learning.`);
  }
  const result =
    depth === 'learning'
      ? env.learning.getLearningPacket(capabilityId)
      : env.awareness.inspect(capabilityId, { depth });

  console.log(JSON.stringify(result, null, 2));
  if (!result.found) process.exitCode = 1;
}

function runKnowledge(env, positionals, flags) {
  if (flags['trace-form']) {
    const res = env.knowledge.traceFormToDsh(flags['trace-form']);
    console.log(JSON.stringify(res, null, 2));
    if (!res.found) process.exitCode = 1;
    return;
  }
  if (flags['trace-dsh']) {
    const res = env.knowledge.traceDshToForms(flags['trace-dsh']);
    console.log(JSON.stringify(res, null, 2));
    if (!res.found) process.exitCode = 1;
    return;
  }
  if (flags.diagnose) {
    const res = env.knowledge.diagnoseAntipattern(flags.diagnose, { limit: parseLimit(flags.limit, 5) });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const offset = flags.offset === undefined ? 0 : Number(flags.offset);
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`Invalid --offset "${flags.offset}". Expected a non-negative integer.`);
  }
  const query = positionals.join(' ').trim();
  const result = env.knowledge.query({
    query,
    id: flags.id || undefined,
    layer: flags.layer || undefined,
    offset,
    discipline: flags.discipline || undefined,
    type: flags.type || undefined,
    limit: parseLimit(flags.limit, 5),
  });

  if (flags.json || flags.layer || flags.id) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  for (const hint of result.layeredSuggestions??[]) console.log(hint.id, hint.zh || hint.title);
  console.log(`Matched ${result.totalMatched} knowledge entries for "${query}":`);
  for (const entry of result.entries) {
    console.log(`  - ${entry.id}: ${entry.title} [${entry.type}] (${entry.disciplines.join(', ')})`);
    if (entry.core_idea) console.log(`    ${entry.core_idea.replace(/\r?\n/g, ' ').slice(0, 140)}`);
  }
}

function formatMcpServerEndpoint(srv) {
  if (srv.transport === 'streamable-http') {
    return srv.url || '(no url)';
  }
  return [srv.command, ...(srv.args ?? [])].filter(Boolean).join(' ');
}

function runMcp(env, positionals, flags) {
  const sub = positionals[0] || 'list';
  if (sub === 'list') {
    if (!existsSync(env.mcpPresetsPath)) {
      throw new Error('MCP presets file not found.');
    }
    const presets = env.mcpBridge.loadPresetsFile(env.mcpPresetsPath);
    if (flags.json) {
      console.log(JSON.stringify(presets, null, 2));
      return;
    }
    console.log('Curated MCP Stack Presets:');
    for (const [stackName, stack] of Object.entries(presets.stacks ?? {})) {
      console.log(`  ${stackName} — ${stack.description ?? ''}`);
      for (const srv of stack.servers ?? []) {
        const envHint = srv.envKeys?.length ? ` [env: ${srv.envKeys.join(', ')}]` : '';
        console.log(`    - ${srv.id} (${srv.transport}): ${formatMcpServerEndpoint(srv)}${envHint}`);
      }
    }
    return;
  }

  if (sub === 'generate') {
    const serverId = positionals[1];
    if (!serverId) {
      throw new Error('mcp generate requires a <serverId>.');
    }
    const transport = flags.transport ?? 'stdio';
    if (!VALID_TRANSPORTS.has(transport)) {
      throw new Error(`Invalid --transport '${transport}'. Expected 'stdio' or 'streamable-http'.`);
    }
    const command = typeof flags.command === 'string' ? flags.command : '';
    const url = typeof flags.url === 'string' ? flags.url : '';

    if (transport === 'stdio' && !command) {
      throw new Error('--command is required for stdio MCP transport.');
    }
    if (transport === 'streamable-http' && !url) {
      throw new Error('--url is required for streamable-http MCP transport.');
    }

    const bundle = env.mcpBridge.generateDshMcpBundle({
      serverId,
      transport,
      command,
      args: parseCsv(flags.args),
      url,
      envKeys: parseCsv(flags.env),
    });
    console.log(JSON.stringify(bundle, null, 2));
    return;
  }

  throw new Error(`Unknown mcp subcommand '${sub}'. Use 'mcp list' or 'mcp generate'.`);
}

function runSdk(_env, positionals, flags) {
  const sub = positionals[0] || 'check-host';
  if (sub === 'check-host') {
    const pkgJson = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'));
    const res = checkHostCompatibility(pkgJson, flags['dsh-version'] ?? '0.4.0-rc.2');
    const supportedHosts = ['0.3.0-rc.5', '0.4.0-rc.2'].map((version) => ({
      version,
      compatible: checkHostCompatibility(pkgJson, version).compatible,
    }));
    console.log(JSON.stringify({ ...res, supportedHosts }, null, 2));
    if (!res.compatible) process.exitCode = 1;
    return;
  }
  if (sub === 'scaffold') {
    const name = positionals[1];
    if (!name) throw new Error('sdk scaffold requires a <pluginName>.');
    if (!flags.out) throw new Error('sdk scaffold requires --out=<dir>.');
    const res = generatePluginScaffold({
      name,
      description: flags.description ?? `DSH plugin ${name}`,
      targetDir: resolve(flags.out),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  throw new Error(`Unknown sdk subcommand '${sub}'. Use 'sdk check-host' or 'sdk scaffold'.`);
}

function runDoctor(env, flags) {
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  const nodeOk = (major === 24 && (minor > 22 || (minor === 22 && patch >= 3))) ||
    major > 26 || (major === 26 && (minor > 13 || (minor === 13 && patch >= 1)));
  const domainsOk = env.counts.domainCount === 16;
  const knowledgeOk = env.knowledgeValidation.ok;
  const layersOk =
    env.counts.layerForms >= 80 &&
    env.counts.layerMechanisms >= 30 &&
    env.counts.layerDshOps >= 30 &&
    env.counts.layerAntipatterns >= 30;
  const localToolsOk = env.counts.localToolsCount >= 12;
  const iconExists = existsSync(join(ROOT_DIR, 'icon.svg'));
  const localesOk = existsSync(join(ROOT_DIR, 'locale', 'en.json')) && existsSync(join(ROOT_DIR, 'locale', 'zh.json'));
  const healthy = nodeOk && domainsOk && knowledgeOk && layersOk && localToolsOk && iconExists && localesOk;

  const report = {
    healthy,
    version: PKG_VERSION,
    enginesDsh: PKG_MANIFEST.engines?.dsh,
    iconExists,
    localesOk,
    scope: 'static_assets_only',
    dshMountTested: false,
    nodeVersion: process.versions.node,
    nodeOk,
    catalogCount: env.counts.catalogCount,
    domainCount: env.counts.domainCount,
    domainsOk,
    localToolsCount: env.counts.localToolsCount,
    localToolsOk,
    knowledgeCount: env.counts.knowledgeCount,
    layerCounts: {
      forms: env.counts.layerForms,
      mechanisms: env.counts.layerMechanisms,
      dshOps: env.counts.layerDshOps,
      antipatterns: env.counts.layerAntipatterns,
    },
    totalKnowledgeItems: env.counts.totalKnowledgeItems,
    disciplineCount: env.counts.disciplineCount,
    knowledgeOk,
    layersOk,
    skillsCount: env.counts.skillsCount,
    profilesCount: env.counts.profilesCount,
    researchJsonCount: env.counts.researchJsonCount,
    validationErrors: env.knowledgeValidation.errors,
    missingDisciplines: env.knowledgeValidation.missingDisciplines,
  };

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`GIH-DSH ${PKG_VERSION} static assets only. DSH loading and tool access not tested.`);
    console.log(`  Node.js:      v${report.nodeVersion} (${nodeOk ? 'OK' : 'REQUIRE ^24.22.3 or >=26.13.1'})`);
    console.log(`  Capabilities: ${report.catalogCount} across ${report.domainCount} domains (${domainsOk ? 'OK' : 'EXPECTED 16'})`);
    console.log(`  Local Tools:  ${report.localToolsCount} pure-compute tools (${localToolsOk ? 'OK' : 'EXPECTED >=12'})`);
    console.log(`  Knowledge:    ${report.totalKnowledgeItems} total (${report.knowledgeCount} deep MD + ${report.layerCounts.forms} forms / ${report.layerCounts.mechanisms} mechs / ${report.layerCounts.dshOps} DSH ops / ${report.layerCounts.antipatterns} antipatterns) (${knowledgeOk && layersOk ? 'OK' : 'FAIL'})`);
    console.log(`  Skills:       ${report.skillsCount}`);
    console.log(`  Profiles:     ${report.profilesCount}`);
    console.log(`  Research DBs: ${report.researchJsonCount}`);
    if (report.validationErrors.length > 0) {
      console.log(`  Errors:       ${report.validationErrors.join('; ')}`);
    }
    if (report.missingDisciplines.length > 0) {
      console.log(`  Missing:      ${report.missingDisciplines.join(', ')}`);
    }
    console.log(`  Status:       ${healthy ? 'HEALTHY' : 'ISSUES FOUND'}`);
  }

  if (!healthy) process.exitCode = 1;
}

function runStatus(env, flags) {
  const domains = env.registry.getDomainsSummary();
  const status = {
    version: PKG_VERSION,
    rootDir: ROOT_DIR,
    nodeVersion: process.versions.node,
    counts: env.counts,
    domains,
    knowledgeValid: env.knowledgeValidation.ok,
  };

  if (flags.json) {
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  console.log(`GIH-DSH ${PKG_VERSION} Environment Status`);
  console.log(`  Root:         ${status.rootDir}`);
  console.log(`  Node.js:      v${status.nodeVersion}`);
  console.log(`  Capabilities: ${env.counts.catalogCount} (${env.counts.domainCount} domains)`);
  console.log(`  Local Tools:  ${env.counts.localToolsCount} pure-compute tools`);
  console.log(`  Knowledge:    ${env.counts.totalKnowledgeItems} total (${env.counts.knowledgeCount} MD + ${env.counts.layerForms} forms / ${env.counts.layerMechanisms} mechs / ${env.counts.layerDshOps} DSH ops / ${env.counts.layerAntipatterns} antipatterns)`);
  console.log(`  Skills:       ${env.counts.skillsCount}`);
  console.log(`  Profiles:     ${env.counts.profilesCount}`);
  console.log(`  Research DBs: ${env.counts.researchJsonCount}`);
  console.log('\nDomains:');
  for (const d of domains) {
    console.log(`  - ${d.domain.padEnd(16)} ${d.count}`);
  }
}

const COMMANDS = {
  discover: runDiscover,
  inspect: runInspect,
  knowledge: runKnowledge,
  mcp: runMcp,
  sdk: runSdk,
  doctor: (env, _rest, flags) => runDoctor(env, flags),
  status: (env, _rest, flags) => runStatus(env, flags),
};

function main() {
  try {
    const { positionals, flags } = parseArgs(process.argv.slice(2));
    const cmd = positionals[0] || 'help';
    const rest = positionals.slice(1);

    if (cmd === 'help' || flags.help) {
      printHelp();
      return;
    }

    const handler = COMMANDS[cmd];
    if (!handler) {
      throw new Error(`Unknown command '${cmd}'. Run 'gih-dsh help' for usage.`);
    }

    if (cmd === 'discover' || cmd === 'inspect') {
      // Use the same built-ins and catalog as the SDK. No user profile or live Agent.
      const runtime = createGihRuntime(null, { lazyBootstrap: true });
      try { handler(runtime, rest, flags); } finally { runtime.dispose(); }
    } else {
      handler(loadEnvironment(), rest, flags);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();

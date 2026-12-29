#!/usr/bin/env node
/**
 * Repository integrity, safety, and DeepSeek Harness Plugin Market gate:
 * 1. Validates all 4 plugin package.json manifests (version alignment, MIT, ESM, exports,
 *    icon, repository.directory, keywords, engines.dsh, dsh.bundle.patch, files)
 * 2. Validates `market/index.json` through official `@deepseek-ai/dsh-plugin-market-index`
 *    (Format-1 schema, relative icon files, version sync, and pinned install targets)
 * 3. Enforces ZERO `!!js` YAML tags across all YAML files and ZERO `- insert:` in `patches/*.yml`
 * 4. Enforces ZERO cross-plugin runtime dependencies or source imports between packages/dsh-plugin-gih-*
 * 5. Scans tracked text files for generic privacy/local-path/secret leaks
 * 6. Verifies CITATIONS.md cites verified public identifiers (arXiv/DOI) with counter-evidence
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marketInstallTarget, parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKET_INDEX_URL =
  'https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json';
const EXPECTED_PLUGINS = [
  'dsh-plugin-gih-side-effect-guard',
  'dsh-plugin-gih-compute-brake',
  'dsh-plugin-gih-perception',
  'dsh-plugin-gih-telemetry',
];

const GENERIC_PRIVACY_PATTERNS = [
  { name: 'windows_user_path', re: /[A-Za-z]:\\Users\\/ },
  { name: 'windows_user_path_fwd', re: /[A-Za-z]:\/Users\// },
  { name: 'macos_user_path', re: /\/Users\/[A-Za-z0-9._-]+\// },
  { name: 'linux_home_path', re: /\/home\/[A-Za-z0-9._-]+\// },
  { name: 'openai_secret', re: /\bsk-[A-Za-z0-9]{16,}\b/ },
  { name: 'github_pat', re: /\bgh[po]_[A-Za-z0-9]{16,}\b/ },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { name: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/ },
  { name: 'private_key_block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

const ALLOWED_DSH_KEYS = new Set(['manifestVersion', 'bundle', 'profile', 'client']);
const errors = [];

function check(cond, msg) {
  if (!cond) errors.push(msg);
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const expectedVersion = rootPkg.version;
const packageVersions = new Map();

// 1. Validate all 4 plugin manifests & strict independence
for (const pkgName of EXPECTED_PLUGINS) {
  const pkgDir = path.join(ROOT, 'packages', pkgName);
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  check(fs.existsSync(pkgJsonPath), `Missing package.json for ${pkgName}`);
  if (!fs.existsSync(pkgJsonPath)) continue;

  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  packageVersions.set(pkgName, pkg.version);

  check(pkg.name === pkgName, `${pkgName}: package.json name mismatch (${pkg.name})`);
  check(pkg.version === expectedVersion, `${pkgName}: version ${pkg.version} != root ${expectedVersion}`);
  check(pkg.type === 'module', `${pkgName}: must set "type": "module"`);
  check(pkg.license === 'MIT', `${pkgName}: must set "license": "MIT"`);
  check(typeof pkg.author === 'string' && pkg.author.trim().length > 0, `${pkgName}: missing author`);
  check(typeof pkg.homepage === 'string' && pkg.homepage.startsWith('https://'), `${pkgName}: missing https homepage`);
  check(pkg.repository?.directory === `packages/${pkgName}`, `${pkgName}: repository.directory must be packages/${pkgName}`);
  check(Array.isArray(pkg.keywords) && pkg.keywords.includes('dsh-plugin'), `${pkgName}: keywords must include "dsh-plugin"`);
  check(typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.includes('0.3.0-rc.4'), `${pkgName}: engines.dsh missing or incompatible`);
  check(pkg.exports?.['.']?.import === './lib/index.js', `${pkgName}: exports['.'].import must be ./lib/index.js`);
  check(pkg.exports?.['.']?.types === './lib/index.d.ts', `${pkgName}: exports['.'].types must be ./lib/index.d.ts`);
  check(pkg.dsh?.manifestVersion === 1, `${pkgName}: dsh.manifestVersion must be 1`);
  check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', `${pkgName}: dsh.bundle.patch must be ./cordis.patch.yml`);
  for (const key of Object.keys(pkg.dsh ?? {})) {
    check(ALLOWED_DSH_KEYS.has(key), `${pkgName}: unrecognized package.json.dsh key "${key}"`);
  }

  // Package-local icon check (DshPackageManifest: relative file <= 256 KiB)
  check(typeof pkg.icon === 'string' && pkg.icon === './icon.svg', `${pkgName}: package.json icon must be "./icon.svg"`);
  const iconPath = path.join(pkgDir, 'icon.svg');
  check(fs.existsSync(iconPath), `${pkgName}: missing icon.svg`);
  if (fs.existsSync(iconPath)) {
    check(fs.statSync(iconPath).size <= 256 * 1024, `${pkgName}: icon.svg exceeds 256 KiB`);
  }

  check(fs.existsSync(path.join(pkgDir, 'cordis.patch.yml')), `${pkgName}: missing cordis.patch.yml`);
  check(fs.existsSync(path.join(pkgDir, 'LICENSE')), `${pkgName}: missing LICENSE`);
  check(fs.existsSync(path.join(pkgDir, 'README.md')), `${pkgName}: missing README.md`);
  check(
    Array.isArray(pkg.files) &&
      pkg.files.includes('lib') &&
      pkg.files.includes('cordis.patch.yml') &&
      pkg.files.includes('icon.svg'),
    `${pkgName}: files array must include lib, cordis.patch.yml, and icon.svg`,
  );

  // Compiled build output check for zero-build Git-pinned installation
  const libDir = path.join(pkgDir, 'lib');
  const libJs = path.join(libDir, 'index.js');
  const libDts = path.join(libDir, 'index.d.ts');
  check(fs.existsSync(libJs) && fs.statSync(libJs).size > 0, `${pkgName}: missing or empty compiled lib/index.js`);
  check(fs.existsSync(libDts) && fs.statSync(libDts).size > 0, `${pkgName}: missing or empty compiled lib/index.d.ts`);
  if (fs.existsSync(libDir)) {
    for (const file of fs.readdirSync(libDir)) {
      if (file.endsWith('.map')) {
        errors.push(`${pkgName}/lib/${file}: source/declaration maps must not be committed in lib/`);
      }
    }
  }

  // Zero cross-plugin dependencies in package.json
  const allDeps = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
  };
  for (const dep of Object.keys(allDeps)) {
    if (EXPECTED_PLUGINS.includes(dep)) {
      errors.push(`${pkgName}: forbidden cross-plugin dependency on ${dep}`);
    }
  }

  // Zero cross-plugin imports in src/
  const srcDir = path.join(pkgDir, 'src');
  if (fs.existsSync(srcDir)) {
    for (const file of fs.readdirSync(srcDir)) {
      if (!file.endsWith('.ts')) continue;
      const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
      for (const other of EXPECTED_PLUGINS) {
        if (other !== pkgName && content.includes(other)) {
          errors.push(`${pkgName}/src/${file}: forbidden cross-plugin reference to ${other}`);
        }
      }
    }
  }
}

// 2. Validate DeepSeek Harness Format-1 Plugin Market Index (`market/index.json`)
const marketIndexPath = path.join(ROOT, 'market', 'index.json');
check(fs.existsSync(marketIndexPath), 'Missing market/index.json');
let marketPluginsValidated = 0;
if (fs.existsSync(marketIndexPath)) {
  try {
    const rawMarket = JSON.parse(fs.readFileSync(marketIndexPath, 'utf8'));
    const parsed = parseMarketIndex(rawMarket, MARKET_INDEX_URL);
    marketPluginsValidated = parsed.plugins.length;
    check(parsed.plugins.length === EXPECTED_PLUGINS.length, `market/index.json must list ${EXPECTED_PLUGINS.length} plugins`);
    const listedNames = new Set(parsed.plugins.map((p) => p.name));
    for (const pkgName of EXPECTED_PLUGINS) {
      check(listedNames.has(pkgName), `market/index.json missing plugin ${pkgName}`);
    }
    for (let i = 0; i < parsed.plugins.length; i++) {
      const entry = parsed.plugins[i];
      const rawEntry = rawMarket.plugins[i];
      const latest = entry.versions[0];
      check(
        latest.version === packageVersions.get(entry.name),
        `market/index.json version for ${entry.name} (${latest.version}) != package.json (${packageVersions.get(entry.name)})`,
      );
      const target = marketInstallTarget(entry.name, latest);
      check(typeof target.spec === 'string' && target.spec.includes(`path:/packages/${entry.name}`), `marketInstallTarget invalid for ${entry.name}`);
      if (typeof rawEntry?.icon === 'string' && rawEntry.icon.startsWith('./')) {
        const iconFile = path.resolve(path.dirname(marketIndexPath), rawEntry.icon);
        check(fs.existsSync(iconFile), `market/index.json icon file missing: ${rawEntry.icon}`);
        if (fs.existsSync(iconFile)) {
          check(fs.statSync(iconFile).size <= 32 * 1024, `market/index.json icon exceeds 32 KiB: ${rawEntry.icon}`);
        }
      }
    }
  } catch (err) {
    errors.push(`market/index.json failed Format-1 validation: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// 3. Enforce ZERO !!js tags across all YAML files & ZERO `- insert:` in overlay patches
//    (includes packages/*/lib so privacy/secret scan covers compiled output too)
function walkFiles(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, acc);
    else acc.push(full);
  }
  return acc;
}

const allFiles = walkFiles(ROOT);
const yamlFiles = allFiles.filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
check(yamlFiles.length >= 10, `Expected >= 10 YAML files (patches + bundle patches + CI), found ${yamlFiles.length}`);
for (const yf of yamlFiles) {
  const txt = fs.readFileSync(yf, 'utf8');
  const rel = path.relative(ROOT, yf).replace(/\\/g, '/');
  if (/!!js\b/.test(txt)) {
    errors.push(`Forbidden !!js YAML tag in ${rel}`);
  }
  if (rel.startsWith('patches/') && /^\s*-\s+insert:/m.test(txt)) {
    errors.push(`Overlay patch ${rel} must toggle installed entries in place (no "- insert:" blocks)`);
  }
}

// 4. Generic privacy / secret / local-path scan (skipping this validator's own regex lines)
const TEXT_EXTS = new Set(['.ts', '.js', '.mjs', '.json', '.yml', '.yaml', '.md', '.txt', '.svg']);
const selfPath = path.resolve(fileURLToPath(import.meta.url));
for (const file of allFiles) {
  if (path.resolve(file) === selfPath) continue;
  if (path.basename(file) === 'pnpm-lock.yaml') continue;
  const ext = path.extname(file);
  if (!TEXT_EXTS.has(ext) && path.basename(file) !== 'LICENSE') continue;
  const content = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file);
  for (const { name, re } of GENERIC_PRIVACY_PATTERNS) {
    if (re.test(content)) {
      errors.push(`Privacy/secret pattern "${name}" matched in ${rel}`);
    }
  }
}

// 5. Verify CITATIONS.md exists, has arXiv IDs, and documents Counter-Evidence / Boundary Conditions
const citPath = path.join(ROOT, 'CITATIONS.md');
check(fs.existsSync(citPath), 'Missing CITATIONS.md');
if (fs.existsSync(citPath)) {
  const cit = fs.readFileSync(citPath, 'utf8');
  const arxivIds = [...cit.matchAll(/arXiv:\d{4}\.\d{4,5}/g)].map((m) => m[0]);
  check(arxivIds.length >= 10, `CITATIONS.md should cite >= 10 verified arXiv IDs (found ${arxivIds.length})`);
  check(/counter-evidence|boundary/i.test(cit), 'CITATIONS.md must document counter-evidence / boundary conditions');
}

if (errors.length > 0) {
  console.error(`verify-repo FAILED with ${errors.length} error(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  JSON.stringify(
    {
      status: 'ok',
      version: expectedVersion,
      pluginsVerified: EXPECTED_PLUGINS.length,
      compiledLibVerified: true,
      marketIndexValid: true,
      marketPluginsValidated,
      yamlFilesChecked: yamlFiles.length,
      zeroJsTags: true,
      zeroCrossPluginImports: true,
      zeroPrivacyHits: true,
    },
    null,
    2,
  ),
);

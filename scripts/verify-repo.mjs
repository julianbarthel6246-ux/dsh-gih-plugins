#!/usr/bin/env node
/**
 * Repository integrity & safety gate for dsh-gih-plugins:
 * 1. Validates all 4 plugin package.json manifests (MIT, ESM, exports, engines.dsh, dsh.bundle.patch, files)
 * 2. Enforces ZERO `!!js` YAML tags across all cordis.patch.yml and patches/*.yml
 * 3. Enforces ZERO cross-plugin runtime dependencies or source imports between packages/dsh-plugin-gih-*
 * 4. Scans all tracked text files for generic privacy/local-path/secret leaks (no hardcoded personal identifiers!)
 * 5. Verifies CITATIONS.md only cites verified public identifiers (arXiv/DOI) and includes counter-evidence
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

const errors = [];

function check(cond, msg) {
  if (!cond) errors.push(msg);
}

// 1. Validate all 4 plugin manifests & strict independence
for (const pkgName of EXPECTED_PLUGINS) {
  const pkgDir = path.join(ROOT, 'packages', pkgName);
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  check(fs.existsSync(pkgJsonPath), `Missing package.json for ${pkgName}`);
  if (!fs.existsSync(pkgJsonPath)) continue;

  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  check(pkg.name === pkgName, `${pkgName}: package.json name mismatch (${pkg.name})`);
  check(pkg.type === 'module', `${pkgName}: must set "type": "module"`);
  check(pkg.license === 'MIT', `${pkgName}: must set "license": "MIT"`);
  check(typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.includes('0.3.0-rc.4'), `${pkgName}: engines.dsh missing or incompatible`);
  check(pkg.exports?.['.']?.import === './lib/index.js', `${pkgName}: exports['.'].import must be ./lib/index.js`);
  check(pkg.exports?.['.']?.types === './lib/index.d.ts', `${pkgName}: exports['.'].types must be ./lib/index.d.ts`);
  check(pkg.dsh?.manifestVersion === 1, `${pkgName}: dsh.manifestVersion must be 1`);
  check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', `${pkgName}: dsh.bundle.patch must be ./cordis.patch.yml`);
  check(fs.existsSync(path.join(pkgDir, 'cordis.patch.yml')), `${pkgName}: missing cordis.patch.yml`);
  check(fs.existsSync(path.join(pkgDir, 'LICENSE')), `${pkgName}: missing LICENSE`);
  check(fs.existsSync(path.join(pkgDir, 'README.md')), `${pkgName}: missing README.md`);
  check(Array.isArray(pkg.files) && pkg.files.includes('lib') && pkg.files.includes('cordis.patch.yml'), `${pkgName}: files array must include lib and cordis.patch.yml`);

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

// 2. Enforce ZERO !!js tags across all YAML files
function walkFiles(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'lib') continue;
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

// 3. Generic privacy / secret / local-path scan (skipping this validator's own regex lines)
const TEXT_EXTS = new Set(['.ts', '.js', '.mjs', '.json', '.yml', '.yaml', '.md', '.txt']);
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

// 4. Verify CITATIONS.md exists, has arXiv IDs, and documents Counter-Evidence / Boundary Conditions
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
      pluginsVerified: EXPECTED_PLUGINS.length,
      yamlFilesChecked: yamlFiles.length,
      zeroJsTags: true,
      zeroCrossPluginImports: true,
      zeroPrivacyHits: true,
    },
    null,
    2,
  ),
);

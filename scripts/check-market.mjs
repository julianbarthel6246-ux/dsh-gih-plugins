// Use the same validator as the selected DSH CLI. No network access.
// Separates (A) published market/index.json commit consistency from (B) candidate package compatibility.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkHostCompatibility } from '../src/sdk.js';

const cliArgs = process.argv.slice(2);
const requireCommitVerify = cliArgs.includes('--require-commit-verify') || process.env.CI === 'true';
const cliDirArg = cliArgs.find((a) => !a.startsWith('--'));
const req = createRequire(resolve(cliDirArg ?? '../gih-test-cli', 'package.json'));
const { parseMarketIndex, marketInstallTarget } = await import(
  pathToFileURL(req.resolve('@deepseek-ai/dsh-plugin-market-index'))
);
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const cliVersion = req('@deepseek-ai/dsh-plugin-market-index/package.json').version;
assert.ok(['0.3.0-rc.5', '0.4.0-rc.2'].includes(cliVersion), 'Unexpected DSH version: ' + cliVersion);
assert.equal(checkHostCompatibility(pkg, cliVersion).compatible, true);

let evalCompat;
try {
  ({ evaluatePluginCompatibility: evalCompat } = await import(
    pathToFileURL(req.resolve('@deepseek-ai/dsh-app-boot'))
  ));
} catch {}

const url = 'https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json';
const raw = JSON.parse(readFileSync('market/index.json', 'utf8'));
for (const [label, text] of [
  ['title', raw.title],
  ['description', raw.description],
  ['categories.tools.title', raw.metadata?.categories?.tools?.title],
  ['plugins[0].title', raw.plugins?.[0]?.title],
  ['plugins[0].description', raw.plugins?.[0]?.description],
]) {
  assert.equal(typeof text?.en, 'string', label + ' must include en');
  assert.ok(typeof text?.zh === 'string' && text.zh.trim(), label + ' must include non-empty zh (DSH built-in locale id)');
  assert.equal(Object.hasOwn(text ?? {}, 'zh-cn'), false, label + ' must not use zh-cn');
}

// (A) Published index consistency verification
const index = parseMarketIndex(raw, url);
assert.equal(index.plugins.length, 1);
const [plugin] = index.plugins;
assert.equal(plugin.name, pkg.name);
assert.equal(plugin.versions.length, 1);
const [v] = plugin.versions;
assert.equal(raw.plugins[0].version ?? v.version, v.version, 'Market versions disagree');
assert.equal(plugin.name, pkg.name);
assert.equal(v.source.type, 'git');
assert.equal(v.source.path, undefined);
const { spec } = marketInstallTarget(plugin.name, v);
assert.equal(spec, pkg.repository.url + '#' + v.source.commit);

// Verify the pinned source.commit actually matches market/index.json's declared version.
// Inside a git checkout (or when --require-commit-verify / CI=true), missing commits MUST fail instead of silently skipping.
let commitChecked = false;
let commitSkipReason = null;
const inGitCheckout = existsSync('.git');
if (inGitCheckout || requireCommitVerify) {
  let committedPkgJson;
  try {
    committedPkgJson = execFileSync('git', ['show', `${v.source.commit}:package.json`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(
      `Failed to read ${v.source.commit}:package.json from git history (shallow clone or missing commit). ` +
      `Fetch the pinned commit before validating market/index.json. (${err?.message ?? err})`
    );
  }
  const committedPkg = JSON.parse(committedPkgJson);
  assert.equal(committedPkg.name, plugin.name, 'market/index.json plugin.name must match git source.commit package.json');
  assert.equal(
    committedPkg.version,
    v.version,
    `market/index.json version (${v.version}) must match git source.commit ${v.source.commit} package.json (${committedPkg.version})`
  );
  commitChecked = true;
} else {
  commitSkipReason = 'not_a_git_checkout';
}

// (B) Candidate package compatibility & in-memory candidate index validation
const candidateIndexRaw = structuredClone(raw);
candidateIndexRaw.plugins[0].version = pkg.version;
candidateIndexRaw.plugins[0].versions[0].version = pkg.version;
candidateIndexRaw.plugins[0].versions[0].engines = { dsh: pkg.engines.dsh };
const candidateIndex = parseMarketIndex(candidateIndexRaw, url);
assert.equal(candidateIndex.plugins[0].versions[0].version, pkg.version);

if (evalCompat) {
  assert.equal(evalCompat({ name: pkg.name, version: v.version, engines: v.engines }, {}, cliVersion), undefined);
  assert.equal(evalCompat(pkg, {}, cliVersion), undefined);
}

console.log(
  JSON.stringify(
    {
      format: index.format,
      package: plugin.name,
      publishedVersion: v.version,
      publishedCommit: v.source.commit,
      publishedCommitVerified: commitChecked,
      ...(commitSkipReason ? { publishedCommitSkipReason: commitSkipReason } : {}),
      candidateVersion: pkg.version,
      candidateDshEngines: pkg.engines.dsh,
      cliVersion,
      spec,
    },
    null,
    2
  )
);

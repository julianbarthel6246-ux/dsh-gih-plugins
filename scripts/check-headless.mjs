// Headless smoke test. No profile under the user's normal DSH_HOME is touched.
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { checkHostCompatibility } from '../src/sdk.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const bin = process.argv[2] ? resolve(process.argv[2]) : require.resolve('@deepseek-ai/dsh/lib/bin.js');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, obj) => writeFileSync(path, JSON.stringify(obj, null, 2) + '\n');
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run via npm run test:headless');
const rootPkg = json(join(root, 'package.json'));
const dshVersion = json(join(dirname(bin), '..', 'package.json')).version;
assert.ok(['0.3.0-rc.5', '0.4.0-rc.2'].includes(dshVersion), `Unexpected DSH version: ${dshVersion}`);
assert.equal(checkHostCompatibility(rootPkg, dshVersion).compatible, true);
const tmp = mkdtempSync(join(tmpdir(), 'gih-headless-'));
const home = join(tmp, 'profile-home');
const profile = join(home, 'profiles', 'headless');
const work = join(tmp, 'empty');
const env = {
  PATH: process.env.PATH,
  HOME: tmp,
  USERPROFILE: tmp,
  LANG: 'C.UTF-8',
  DSH_HOME: home,
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
};
const run = (entry, args, cwd, environment) =>
  execFileSync(process.execPath, [entry, ...args], {
    cwd,
    env: environment,
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 8000000,
  });
try {
  mkdirSync(work);
  run(bin, ['--profile', 'headless', '--dump-config'], work, env);
  const packed = JSON.parse(run(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', tmp], root));
  const artifact = join(tmp, packed[0].filename);
  // A lockfile-only install may cache tarballs but not metadata. Respect npm_config_offline.
  run(npm, ['install', '--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund', artifact], profile);
  const manifest = join(profile, 'package.json');
  const pkg = json(manifest);
  pkg.dsh.profile.bundles.push('@gih-dsh/bundle');
  write(manifest, pkg);
  const fixture = join(profile, 'node_modules', 'gih-offline-check');
  mkdirSync(fixture);
  write(join(fixture, 'package.json'), { name: 'gih-offline-check', version: '1.0.0', type: 'module', main: 'index.js' });
  copyFileSync(join(root, 'tests', 'dsh', 'offline-provider.mjs'), join(fixture, 'index.js'));
  const basePatch = `- id: agent-default-model
  config:
    provider: gih-offline
    model: fixture
- insert:
    - id: offline-check
      name: gih-offline-check
`;

  const modes = [
    {
      label:'off',
      patch:'- id: gih-dsh\n  config:\n    bootstrapMode: "off"\n',
      expectedCalls:[],
    },
    {
      label:'single',
      patch:'- id: gih-dsh\n  config:\n    bootstrapMode: single\n',
      expectedCalls:['cap_discover','org_manage','cap_inspect','cap_create','gih_user_counts','org_manage','org_knowledge_query','org_manage'],
      expectedActivated:['cap_inspect','cap_create','gih_tokenize','gih_word_stats'],
      activateIdx:1,
      inspectIdx:2,
    },
    {
      label: 'full',
      patch: '',
      expectedCalls: ['cap_discover', 'cap_inspect', 'org_manage', 'cap_create', 'gih_user_counts'],
      expectedActivated: ['gih_tokenize', 'gih_word_stats'],
      activateIdx: 2,
      inspectIdx: 1,
    },
    {
      label: 'minimal',
      patch: `- id: gih-dsh
  config:
    minimalBootstrap: true
    registerSkills: false
`,
      expectedCalls: ['cap_discover', 'cap_inspect', 'org_manage', 'cap_create', 'gih_user_counts'],
      expectedActivated: ['gih_tokenize', 'gih_word_stats', 'cap_create'],
      activateIdx: 2,
      inspectIdx: 1,
    },
    {
      label: 'dual',
      patch: `- id: gih-dsh
  config:
    bootstrapMode: dual
    lazyBootstrap: true
    registerSkills: false
`,
      expectedCalls: ['cap_discover', 'org_manage', 'cap_inspect', 'cap_create', 'gih_user_counts'],
      expectedActivated: ['cap_inspect', 'cap_create', 'gih_tokenize', 'gih_word_stats'],
      activateIdx: 1,
      inspectIdx: 2,
    },
  ];

  const runs = [];
  for (const m of modes) {
    writeFileSync(join(profile, 'cordis.patch.yml'), basePatch + m.patch);
    const config = run(bin, ['--profile', 'headless', '--dump-config'], work, env);
    assert.match(config, /id: gih-dsh/);
    const events = run(bin, ['headless', '--json', 'fixture'], work, env)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const names = events.filter((e) => e.type === 'tool_call').map((e) => e.tool);
    assert.deepEqual(names, m.expectedCalls);
    if (m.label === 'off') {
      assert.equal(events.at(-1).text,'GIH_OFF');
      runs.push({mode:m.label,calls:names,result:'GIH_OFF'});
      continue;
    }
    const results = events
      .filter((e) => e.type === 'tool_result')
      .map((e) => {
        assert.equal(e.status, 'completed');
        return JSON.parse(e.result);
      });
    if (m.label === 'single') assert.equal(results[0].manager, 'pending_next_step');
    assert.equal(results[0].capabilities[0].id, 'gih_tokenize');
    assert.equal(results[m.inspectIdx].capability.binding, 'optional');
    assert.deepEqual(results[m.activateIdx].activated, m.expectedActivated);
    assert.equal(results[3].activated, true);
    assert.deepEqual(results[4].outputs.b, { total: 4, unique: 3 });
    if (m.label === 'single') {
      assert.equal(results[6].results[0].id,'form_blinded_peer_review');
      assert.equal(results[7].value.verified,true);
      assert.deepEqual(results[7].value.value,{sum:183,high:1});
      assert.equal(events.at(-1).text,'GIH_CSV 183/1');
    } else assert.equal(events.at(-1).text,'GIH_OK 4/3');
    runs.push({
      mode: m.label,
      calls: names,
      activated: results[m.activateIdx].activated,
      result: results[4].outputs.b,
      ...(m.label === 'single'?{knowledgeHit:results[6].results[0].id, csv:results[7].value}:{}),
    });
  }
  console.log(
    JSON.stringify(
      {
        host: '@deepseek-ai/dsh@' + dshVersion,
        provider: 'offline scripted',
        npmIntegrity: packed[0].integrity,
        runs,
        passed: true,
      },
      null,
      2
    )
  );
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}

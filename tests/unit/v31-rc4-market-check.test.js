import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve('.');
const CLI_CANDIDATES = [
  process.env.DSH_CLI_DIR,
  resolve('../dsh-hosts/cli-0.4.0-rc.2'),
  resolve('../dsh-hosts/cli-0.3.0-rc.5'),
  resolve('../gih-test-cli'),
  REPO_ROOT,
].filter(Boolean);
const CLI_DIR = CLI_CANDIDATES.find((dir) => existsSync(join(dir, 'node_modules/@deepseek-ai/dsh-plugin-market-index'))) ?? null;

test('RC4-5.2: check-market.mjs verifies real repo commit, rejects tampered 3.0.5, and fails on shallow clone missing pinned commit', (t) => {
  if (!CLI_DIR) {
    t.skip('No local DSH CLI directory with @deepseek-ai/dsh-plugin-market-index found (set DSH_CLI_DIR to run)');
    return;
  }

  // 1) Positive check on real repo with --require-commit-verify
  const okOut = execFileSync(process.execPath, [join(REPO_ROOT, 'scripts/check-market.mjs'), CLI_DIR, '--require-commit-verify'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  const okJson = JSON.parse(okOut);
  const entry = JSON.parse(readFileSync(join(REPO_ROOT, 'market/index.json'), 'utf8')).plugins[0];
  const pin = entry.versions[0];
  const manifest = JSON.parse(execFileSync('git', ['show', pin.source.commit + ':package.json'], { encoding: 'utf8' }));
  assert.equal(okJson.publishedVersion, manifest.version);
  assert.equal(okJson.publishedCommit, pin.source.commit);
  assert.equal(entry.version ?? pin.version, manifest.version);
  assert.equal(manifest.name, entry.name);
  assert.equal(okJson.publishedCommitVerified, true);

  // 2) Negative check: tampered version 3.0.5 against the pinned commit MUST fail (exit != 0)
  const tmpRoot = mkdtempSync(join(tmpdir(), 'gih-mkt-neg-'));
  try {
    const repoCopy = join(tmpRoot, 'repo-tampered');
    execFileSync('git', ['clone', '--quiet', '--no-hardlinks', REPO_ROOT, repoCopy], { stdio: 'pipe' });
    const mktPath = join(repoCopy, 'market', 'index.json');
    const rawMkt = JSON.parse(readFileSync(mktPath, 'utf8'));
    rawMkt.plugins[0].version = '3.0.5';
    rawMkt.plugins[0].versions[0].version = '3.0.5';
    writeFileSync(mktPath, JSON.stringify(rawMkt, null, 2) + '\n', 'utf8');

    const badVer = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/check-market.mjs'), CLI_DIR, '--require-commit-verify'], {
      cwd: repoCopy,
      encoding: 'utf8',
    });
    assert.notEqual(badVer.status, 0, 'Tampered version 3.0.5 must be rejected');

    // 3) Negative check: depth=1 shallow clone missing pinned commit MUST fail (not silently skip!)
    const shallowCopy = join(tmpRoot, 'repo-shallow');
    execFileSync('git', ['clone', '--quiet', '--depth=1', pathToFileURL(REPO_ROOT).href, shallowCopy], { stdio: 'pipe' });
    const shallowRes = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/check-market.mjs'), CLI_DIR, '--require-commit-verify'], {
      cwd: shallowCopy,
      encoding: 'utf8',
    });
    assert.notEqual(shallowRes.status, 0, 'Shallow clone missing pinned commit must fail under --require-commit-verify');
    assert.match(shallowRes.stderr, /shallow clone or missing commit/i);

    // 4) Unpacked non-git directory without --require-commit-verify skips cleanly with explicit skipReason
    const nonGitDir = join(tmpRoot, 'unpacked');
    cpSync(join(REPO_ROOT, 'package.json'), join(nonGitDir, 'package.json'));
    cpSync(join(REPO_ROOT, 'market'), join(nonGitDir, 'market'), { recursive: true });
    cpSync(join(REPO_ROOT, 'scripts'), join(nonGitDir, 'scripts'), { recursive: true });
    cpSync(join(REPO_ROOT, 'src'), join(nonGitDir, 'src'), { recursive: true });
    const nonGitOut = execFileSync(process.execPath, [join(REPO_ROOT, 'scripts/check-market.mjs'), CLI_DIR], {
      cwd: nonGitDir,
      encoding: 'utf8',
      env: { ...process.env, CI: '' },
    });
    const nonGitJson = JSON.parse(nonGitOut);
    assert.equal(nonGitJson.publishedCommitVerified, false);
    assert.equal(nonGitJson.publishedCommitSkipReason, 'not_a_git_checkout');
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

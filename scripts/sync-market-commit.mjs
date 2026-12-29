#!/usr/bin/env node
/**
 * Stamp a 40-hex Git release commit SHA (and optional version / Unix timestamp)
 * into `market/index.json`, then validate the result through the official
 * `@deepseek-ai/dsh-plugin-market-index` Format-1 parser.
 *
 * Usage:
 *   node scripts/sync-market-commit.mjs <40-hex-sha> [--version 0.2.0] [--timestamp <unix-sec>]
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marketInstallTarget, parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_PATH = path.join(ROOT, 'market', 'index.json');
const RAW_INDEX_URL = 'https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json';
const COMMIT_RE = /^[0-9a-f]{40}$/;

function main() {
  const args = process.argv.slice(2);
  const commit = args[0];
  if (!commit || !COMMIT_RE.test(commit)) {
    console.error('Usage: node scripts/sync-market-commit.mjs <40-lowercase-hex-commit-sha> [--version <semver>] [--timestamp <unix-sec>]');
    process.exit(2);
  }

  let versionOverride;
  let timestampOverride;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--version') versionOverride = args[++i];
    else if (args[i] === '--timestamp') timestampOverride = Number(args[++i]);
  }

  const doc = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
  const ts =
    timestampOverride !== undefined && Number.isInteger(timestampOverride)
      ? timestampOverride
      : Math.floor(Date.now() / 1000);

  for (const plugin of doc.plugins) {
    for (const ver of plugin.versions) {
      if (ver.source?.type === 'git') {
        ver.source.commit = commit;
      }
      if (versionOverride) {
        ver.version = versionOverride;
      }
      if (timestampOverride !== undefined) {
        ver.publishTimestamp = ts;
      }
    }
  }

  // Validate through the official DSH Format-1 parser before writing
  const validated = parseMarketIndex(doc, RAW_INDEX_URL);
  const targets = validated.plugins.map((p) => ({
    name: p.name,
    ...marketInstallTarget(p.name, p.versions[0]),
  }));

  fs.writeFileSync(INDEX_PATH, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ status: 'ok', commit, plugins: targets }, null, 2));
}

main();

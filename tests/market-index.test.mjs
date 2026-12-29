import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marketInstallTarget, parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKET_INDEX_PATH = path.join(ROOT, 'market', 'index.json');
const RAW_INDEX_URL =
  'https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json';

test('market/index.json passes official @deepseek-ai/dsh-plugin-market-index Format-1 validation and resolves icons & install specs', () => {
  const raw = JSON.parse(fs.readFileSync(MARKET_INDEX_PATH, 'utf8'));
  const index = parseMarketIndex(raw, RAW_INDEX_URL);

  assert.equal(index.format, 1);
  assert.equal(index.plugins.length, 4);
  assert.equal(typeof index.title, 'object');
  assert.ok(index.title.en && index.title['zh-cn']);

  const expectedNames = [
    'dsh-plugin-gih-side-effect-guard',
    'dsh-plugin-gih-compute-brake',
    'dsh-plugin-gih-perception',
    'dsh-plugin-gih-telemetry',
  ];
  assert.deepEqual(
    index.plugins.map((p) => p.name),
    expectedNames,
  );

  for (let i = 0; i < index.plugins.length; i++) {
    const plugin = index.plugins[i];
    const rawPlugin = raw.plugins[i];

    // Bilingual localized display strings
    assert.equal(typeof plugin.title, 'object');
    assert.ok(plugin.title.en && plugin.title['zh-cn'], `${plugin.name} must provide en and zh-cn titles`);
    assert.equal(typeof plugin.description, 'object');
    assert.ok(plugin.description.en && plugin.description['zh-cn'], `${plugin.name} must provide en and zh-cn descriptions`);

    // Relative icon resolves against RAW_INDEX_URL and exists on disk (< 2 KiB, no embedded scripts)
    assert.ok(
      plugin.icon?.startsWith('https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/icons/'),
      `resolved icon URL mismatch for ${plugin.name}: ${plugin.icon}`,
    );
    const localIcon = path.resolve(path.dirname(MARKET_INDEX_PATH), rawPlugin.icon);
    assert.equal(fs.existsSync(localIcon), true, `missing icon file ${localIcon}`);
    const svgText = fs.readFileSync(localIcon, 'utf8');
    assert.ok(Buffer.byteLength(svgText, 'utf8') < 2048, `${plugin.name} icon must stay lean (< 2 KiB)`);
    assert.equal(/<script/i.test(svgText), false, 'SVG icons must contain zero scripts');

    // Pinned install target builds exact git+https://<repo>.git#<40-hex>&path:/packages/<name>
    const latest = plugin.versions[0];
    assert.ok(latest);
    const target = marketInstallTarget(plugin.name, latest);
    assert.match(
      target.spec,
      new RegExp(
        `^git\\+https://github\\.com/julianbarthel6246-ux/dsh-gih-plugins\\.git#[0-9a-f]{40}&path:/packages/${plugin.name}$`,
      ),
    );
  }
});

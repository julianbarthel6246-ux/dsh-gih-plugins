import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (relativePath) => JSON.parse(readFileSync(join(ROOT, relativePath), 'utf8'));

test('v3.0.5: package metadata uses DSH built-in locale ids en and zh', () => {
  assert.equal(existsSync(join(ROOT, 'locale', 'en.json')), true);
  assert.equal(existsSync(join(ROOT, 'locale', 'zh.json')), true);
  assert.equal(existsSync(join(ROOT, 'locale', 'zh-cn.json')), false, 'DSH resolves locale keys from file names; zh-cn is not a built-in id');
  for (const locale of ['en', 'zh']) {
    const meta = readJson(`locale/${locale}.json`).meta;
    assert.equal(typeof meta?.title, 'string');
    assert.ok(meta.title.trim());
    assert.equal(typeof meta?.description, 'string');
    assert.ok(meta.description.trim());
  }
  const pkg = readJson('package.json');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
  assert.ok(pkg.files.includes('locale/'));
});

test('v3.0.5: marketplace localized text carries en and zh, never zh-cn', () => {
  const market = readJson('market/index.json');
  const localized = [
    ['title', market.title],
    ['description', market.description],
    ['categories.tools.title', market.metadata.categories.tools.title],
    ['plugins[0].title', market.plugins[0].title],
    ['plugins[0].description', market.plugins[0].description],
  ];
  for (const [label, text] of localized) {
    assert.equal(typeof text.en, 'string', `${label}.en`);
    assert.ok(text.en.trim(), `${label}.en must not be empty`);
    assert.equal(typeof text.zh, 'string', `${label}.zh`);
    assert.ok(text.zh.trim(), `${label}.zh must not be empty`);
    assert.equal(Object.hasOwn(text, 'zh-cn'), false, `${label} must not use zh-cn`);
  }
});

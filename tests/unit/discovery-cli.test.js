import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/gih-dsh.mjs', import.meta.url));
function cli(...args) {
  return JSON.parse(execFileSync(process.execPath, [bin, ...args, '--json'], { encoding: 'utf8' }));
}

test('Offline CLI can find bundled tools and distinguish unbound catalog entries', () => {
  const first = cli('discover', '同行评审', '--limit=1').capabilities[0];
  assert.equal(first.id, 'org_knowledge_query');
  assert.equal(first.binding, 'meta');
  const local = cli('inspect', 'gih_json_query', '--depth=learning').capability;
  assert.equal(local.binding, 'optional');
  assert.ok(local.learning.examples[0].input.rows.length);
  assert.equal(cli('inspect', 'data.sql.duckdb').binding, 'reference');
});

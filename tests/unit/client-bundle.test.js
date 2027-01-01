import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import React from 'react';

const root = new URL('../../', import.meta.url);

test('built DSH client registers the browser factory and exposes the work-mode plugin', async () => {
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  const code = await readFile(new URL('lib/client.js', root), 'utf8');

  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.dsh.client.entry, undefined);
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.ok(pkg.files.includes('lib/'));

  let registration;
  vm.runInNewContext(code, {
    window: {
      __ModuleLoader__: {
        load(entry) {
          registration = entry;
        },
      },
    },
  });

  assert.ok(registration, 'the bundle must call window.__ModuleLoader__.load');
  assert.equal(registration.id, '@gih-dsh/bundle');
  assert.equal(typeof registration.factory, 'function');

  const mod = registration.factory((id) => {
    if (id === 'react') return React;
    throw new Error(`unexpected require(${id})`);
  });
  assert.equal(mod.name, 'gih-dsh-client');
  assert.equal(typeof mod.apply, 'function');
  assert.equal(typeof mod.buildInspectorViewModel, 'function');
  assert.deepEqual(Array.from(mod.inject), ['slots', 'locale', 'configForms']);

  // The registered component must actually be renderable through the exported
  // React instance, not just present as an inert symbol.
  const element = React.createElement(mod.GihWorkModeCard, { view: 'page' });
  assert.equal(React.isValidElement(element), true);
});

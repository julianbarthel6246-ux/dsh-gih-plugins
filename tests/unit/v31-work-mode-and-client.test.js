import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORK_MODE_VALUES,
  WORK_MODE_COPY,
  resolveMode,
  validateWorkMode,
} from '../../src/work-mode.js';
import {
  GihWorkModeController,
  WORK_MODE_OPTIONS,
  apply as applyClientPlugin,
} from '../../src/client.js';

test('M1: resolveMode maps autonomous / assisted / guided to exact entry tool counts and neutral policies', () => {
  const auto = resolveMode({ workMode: 'autonomous' });
  assert.equal(auto.workMode, 'autonomous');
  assert.equal(auto.effectiveBootstrapMode, 'single');
  assert.deepEqual(auto.entryTools, ['cap_discover']);
  assert.equal(auto.promptPolicy.injectStartupNote, true);
  assert.ok(new TextEncoder().encode(auto.promptPolicy.startupNote).length <= 420);
  assert.equal(resolveMode({ workMode: 'autonomous', orientation: 'off' }).promptPolicy.injectStartupNote, false);
  assert.equal(resolveMode({ workMode: 'autonomous', enableProactiveHints: false }).promptPolicy.injectStartupNote, false);
  assert.equal(auto.promptPolicy.allowDiagnosticHints, false);
  assert.equal(auto.skillPolicy.registerSkills, false);

  const assisted = resolveMode({ workMode: 'assisted' });
  assert.equal(assisted.workMode, 'assisted');
  assert.equal(assisted.effectiveBootstrapMode, 'minimal');
  assert.deepEqual(assisted.entryTools, ['cap_discover', 'cap_inspect', 'org_manage']);
  assert.equal(assisted.promptPolicy.injectStartupNote, true);
  assert.doesNotMatch(assisted.promptPolicy.startupNote, /起步两步|【GIH 执行指引】|必须先/);
  assert.equal(assisted.skillPolicy.registerSkills, true);

  const guided = resolveMode({ workMode: 'guided' });
  assert.equal(guided.workMode, 'guided');
  assert.equal(guided.effectiveBootstrapMode, 'full');
  assert.equal(guided.entryTools.length, 9);
  assert.equal(guided.promptPolicy.injectStartupNote, true);
  assert.doesNotMatch(guided.promptPolicy.startupNote, /起步两步|【GIH 执行指引】|必须先/);
  assert.equal(guided.skillPolicy.registerSkills, true);

  for (const m of WORK_MODE_VALUES) {
    assert.ok(WORK_MODE_COPY[m].capDiscoverDescription);
  }
  assert.equal(WORK_MODE_OPTIONS.length, 3);
});

test('M2: legacy config precedence (off > workMode > bootstrapMode > minimalBootstrap > default full), dual notice, ceiling flags, invalid rejection', () => {
  const off = resolveMode({ workMode: 'guided', bootstrapMode: 'off' });
  assert.equal(off.disabled, true);
  assert.equal(off.entryTools.length, 0);
  assert.equal(off.skillPolicy.registerSkills, false);

  const wmWins = resolveMode({ workMode: 'autonomous', bootstrapMode: 'full', minimalBootstrap: false });
  assert.equal(wmWins.workMode, 'autonomous');
  assert.deepEqual(wmWins.entryTools, ['cap_discover']);

  assert.equal(resolveMode({ bootstrapMode: 'single' }).workMode, 'autonomous');
  assert.equal(resolveMode({ bootstrapMode: 'minimal' }).workMode, 'assisted');
  assert.equal(resolveMode({ bootstrapMode: 'full' }).workMode, 'guided');

  const dual = resolveMode({ bootstrapMode: 'dual' });
  assert.equal(dual.effectiveBootstrapMode, 'dual');
  assert.deepEqual(dual.entryTools, ['cap_discover', 'org_manage']);
  assert.equal(dual.legacyDualNotice, true);

  assert.equal(resolveMode({ minimalBootstrap: true }).workMode, 'assisted');
  assert.equal(resolveMode({}).workMode, 'guided');

  const capped = resolveMode({
    workMode: 'guided',
    injectL0Overview: false,
    enableProactiveHints: false,
    registerSkills: false,
  });
  assert.equal(capped.promptPolicy.injectStartupNote, false);
  assert.equal(capped.promptPolicy.allowDiagnosticHints, false);
  assert.equal(capped.skillPolicy.registerSkills, false);

  const bad = validateWorkMode('turbo');
  assert.equal(bad.valid, false);
  assert.equal(bad.code, 'INVALID_WORK_MODE');
});

test('M3: GihWorkModeController handles single-field commit, readback, duplicate no-op, conflict, read-only, and DSH client slot lifecycle', async () => {
  let state = {
    value: { workMode: 'assisted', maxActiveTools: 24, guardMode: 'balanced' },
    revision: 1,
    writable: true,
    ambiguous: false,
  };
  let writeCount = 0;
  const subs = new Set();

  const scope = {
    getSnapshot: () => structuredClone(state),
    subscribe: (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    mutate: async (ops, expectedRevision) => {
      assert.equal(ops.length, 1, 'must perform single-field update only');
      assert.deepEqual(ops[0].path, ['workMode']);
      if (expectedRevision != null && expectedRevision !== state.revision) {
        return false;
      }
      writeCount += 1;
      state = {
        ...state,
        value: { ...state.value, workMode: ops[0].value },
        revision: state.revision + 1,
      };
      for (const fn of subs) fn();
      return true;
    },
    set: async (key, val) => {
      assert.equal(key, 'workMode');
      return scope.mutate([{ op: 'set', path: [key], value: val }]);
    },
  };

  const controller = new GihWorkModeController(scope);
  assert.equal(controller.getSnapshot().selected, 'assisted');
  assert.equal(controller.getSnapshot().revision, 1);

  // Duplicate click -> no-op, zero writes
  const dup = await controller.selectMode('assisted');
  assert.equal(dup.ok, true);
  assert.equal(dup.noop, true);
  assert.equal(writeCount, 0);

  // Switch to autonomous -> single-field update preserves unrelated fields
  const sw = await controller.selectMode('autonomous');
  assert.equal(sw.ok, true);
  assert.equal(writeCount, 1);
  assert.equal(state.value.workMode, 'autonomous');
  assert.equal(state.value.maxActiveTools, 24);
  assert.equal(state.value.guardMode, 'balanced');
  assert.equal(controller.getSnapshot().selected, 'autonomous');

  // Invalid target rejected without write
  const invalid = await controller.selectMode('invalid_mode');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'INVALID_WORK_MODE');
  assert.equal(writeCount, 1);

  // Concurrent revision conflict detected without clobbering external edit
  state.revision = 99;
  state.value.workMode = 'guided';
  const conflict = await controller.selectMode('assisted');
  assert.equal(conflict.ok, false);
  assert.equal(state.value.workMode, 'guided');

  controller.dispose();

  // Read-only scope blocks write cleanly
  const roCtrl = new GihWorkModeController({
    getSnapshot: () => ({ value: { workMode: 'assisted' }, revision: 1, writable: false }),
    set: async () => {
      throw new Error('must not write');
    },
  });
  const roRes = await roCtrl.selectMode('autonomous');
  assert.equal(roRes.ok, false);
  assert.equal(roRes.code, 'READ_ONLY');
  roCtrl.dispose();

  // Mount DSH client plugin via apply(ctx) -> registers the keyed plugins.bundle.config
  // entry for this bundle inside configForms.whileServed. plugins.item is reserved
  // for DSH's official settings pages and is never rendered for a third-party bundle.
  const registeredSlots = [];
  const requestedSlotNames = [];
  const localeRegistered = [];
  const mockClientCtx = {
    locale: {
      register(ns, bundle) {
        localeRegistered.push({ ns, bundle });
      },
      bind: () => (k) => k,
    },
    configForms: {
      get: () => scope,
      whileServed(ids, fn) {
        assert.ok(Array.isArray(ids) && ids.includes('gih-dsh'));
        fn();
      },
    },
    slots: {
      inject(name, fn) {
        requestedSlotNames.push(name);
        assert.ok(['plugins.bundle.config', 'devtools.bottom.tab'].includes(name), `unexpected slot ${name}`);
        return fn();
      },
      register(def, Component) {
        registeredSlots.push({ def, Component });
        return () => {
          registeredSlots.length = 0;
        };
      },
    },
    on() {},
  };

  applyClientPlugin(mockClientCtx);
  assert.deepEqual(requestedSlotNames, ['plugins.bundle.config']);
  assert.equal(registeredSlots.length, 1);
  assert.equal(registeredSlots[0].def.name, 'plugins.bundle.config');
  assert.equal(registeredSlots[0].def.key, '@gih-dsh/bundle');
  assert.equal(registeredSlots[0].def.id, undefined);
  assert.equal(registeredSlots[0].def.locale, 'settings.gih');
  assert.equal(typeof registeredSlots[0].def.inject, 'function');
  assert.ok(!registeredSlots.some((s) => s.def.name === 'plugins.item'));
  assert.ok(localeRegistered.some((l) => l.bundle?.zh && l.bundle?.en));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  resolveMode,
  createEffectiveSnapshot,
  WORK_MODE_VALUES,
  RESOURCE_PREFERENCE_VALUES,
  RESOURCE_PREFERENCE_ORIENTATION_LABELS,
  PREFERENCE_BUTTON_ACTIONS,
  PREFERENCE_NEXT_BY_CURRENT,
  nextResourcePreference,
  getPreferenceObjectives,
  buildOrientationText,
  validateMaxManagedConcurrent,
} from '../../src/index.js';
import {
  GihWorkModeController,
  GihWorkModeCard,
  RESOURCE_PREFERENCE_BUTTONS,
} from '../../src/client.js';

const EXPECTED_TRANSITIONS = {
  economy: { economy: 'economy', balanced: 'balanced', time: 'time', quality: 'quality' },
  balanced: { economy: 'economy', balanced: 'balanced', time: 'time', quality: 'quality' },
  time: { economy: 'economy', balanced: 'balanced', time: 'balanced', quality: 'time_quality' },
  quality: { economy: 'economy', balanced: 'balanced', time: 'time_quality', quality: 'balanced' },
  time_quality: { economy: 'economy', balanced: 'balanced', time: 'quality', quality: 'time' },
};

test('G01 & G02: all 15 (workMode x resourcePreference) combos, orientation byte budgets, and legacy ceilings', () => {
  for (const workMode of WORK_MODE_VALUES) {
    for (const resourcePreference of RESOURCE_PREFERENCE_VALUES) {
      const m = resolveMode({ workMode, resourcePreference }, { strict: true });
      assert.equal(m.workMode, workMode);
      assert.equal(m.resourcePreference, resourcePreference);
      assert.equal(m.promptPolicy.injectStartupNote, true);
      const note = m.promptPolicy.startupNote;
      const expectedPrefix = `GIH · ${RESOURCE_PREFERENCE_ORIENTATION_LABELS[resourcePreference]}`;
      assert.ok(note.startsWith(expectedPrefix), `Expected "${note}" to start with "${expectedPrefix}"`);
      assert.ok(note.includes('cap_discover'), `Expected "${note}" to include cap_discover`);
      const bytes = Buffer.byteLength(note, 'utf8');
      const limit = workMode === 'autonomous' ? 420 : 840;
      assert.ok(bytes <= limit, `${workMode}x${resourcePreference} orientation ${bytes}B > ${limit}B`);

      const snap = createEffectiveSnapshot(m);
      assert.equal(Object.isFrozen(snap), true);
      assert.equal(snap.workMode, workMode);
      assert.equal(snap.resourcePreference, resourcePreference);
    }
  }

  // Legacy enableProactiveHints: false stays silent under orientation: auto
  const legacySilent = resolveMode({ workMode: 'guided', enableProactiveHints: false });
  assert.equal(legacySilent.promptPolicy.injectStartupNote, false);
  // Explicit orientation: on overrides legacy enableProactiveHints: false unless injectL0Overview: false
  const explicitOn = resolveMode({ workMode: 'guided', enableProactiveHints: false, orientation: 'on' });
  assert.equal(explicitOn.promptPolicy.injectStartupNote, true);
  // Hard ceilings always win
  const hardCeiling = resolveMode({ workMode: 'guided', orientation: 'on', injectL0Overview: false });
  assert.equal(hardCeiling.promptPolicy.injectStartupNote, false);
  const skillsCeiling = resolveMode({ workMode: 'guided', registerSkills: false });
  assert.equal(skillsCeiling.skillPolicy.registerSkills, false);
  // off has highest priority
  const offMode = resolveMode({ bootstrapMode: 'off', workMode: 'guided', resourcePreference: 'time_quality', orientation: 'on' });
  assert.equal(offMode.disabled, true);
  assert.equal(offMode.entryTools.length, 0);
  // dual preserved
  const dualMode = resolveMode({ bootstrapMode: 'dual', resourcePreference: 'time_quality' });
  assert.equal(dualMode.workMode, 'dual');
  assert.ok(dualMode.promptPolicy.startupNote.startsWith('GIH · 时间＋质量'));

  // maxManagedConcurrent 0..16 integer validation
  assert.equal(validateMaxManagedConcurrent(0).valid, true);
  assert.equal(validateMaxManagedConcurrent(16).valid, true);
  assert.equal(validateMaxManagedConcurrent(-1).valid, false);
  assert.equal(validateMaxManagedConcurrent(17).valid, false);
  assert.equal(validateMaxManagedConcurrent(2.5).valid, false);
});

test('G04: exact 5x4 resourcePreference transition table and dual-objective flags', () => {
  for (const current of RESOURCE_PREFERENCE_VALUES) {
    for (const action of PREFERENCE_BUTTON_ACTIONS) {
      const next = nextResourcePreference(current, action);
      assert.equal(next, EXPECTED_TRANSITIONS[current][action], `${current} + ${action}`);
      assert.equal(PREFERENCE_NEXT_BY_CURRENT[current][action], next);
    }
  }
  assert.deepEqual(getPreferenceObjectives('time_quality'), ['time', 'quality']);
  assert.deepEqual(getPreferenceObjectives('time'), ['time']);
  assert.deepEqual(getPreferenceObjectives('quality'), ['quality']);
  assert.deepEqual(getPreferenceObjectives('economy'), ['economy']);
  assert.deepEqual(getPreferenceObjectives('balanced'), []);
});

test('G04: GihWorkModeController atomic mutate, 5x4 simultaneous time+quality toggle, and conflict reload submits desired final state', async () => {
  let stored = { workMode: 'guided', resourcePreference: 'time', maxManagedConcurrent: 3 };
  let revision = 1;
  let failNextWithConflict = false;
  const submittedOps = [];

  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { ...stored }, revision, writable: true }),
    mutate: async (ops, expectedRevision) => {
      submittedOps.push({ ops, expectedRevision });
      if (failNextWithConflict || expectedRevision !== revision) {
        failNextWithConflict = false;
        // Simulate external concurrent write bumping revision and changing an unrelated field
        revision += 1;
        stored = { ...stored, maxManagedConcurrent: 5 };
        return false;
      }
      for (const op of ops) {
        if ((op.op === 'set' || op.type === 'set') && Array.isArray(op.path) && op.path.length === 1) {
          stored[op.path[0]] = op.value;
        }
      }
      revision += 1;
      return true;
    },
    reload: async () => ({ value: { ...stored }, revision }),
    subscribe: () => () => {},
  };

  const ctrl = new GihWorkModeController(scope, { locale: 'zh' });
  assert.equal(ctrl.getSnapshot().resourcePreference, 'time');

  // Toggle 'quality' while 'time' is active -> 'time_quality'
  // Simulate a conflict on first attempt: controller marks conflict and retryPending commits desired final 'time_quality'
  failNextWithConflict = true;
  const res = await ctrl.clickPreferenceButton('quality');
  if (!res.ok) {
    assert.equal(res.code, 'REVISION_CONFLICT');
    const retryRes = await ctrl.retryPending();
    assert.equal(retryRes.ok, true);
  }
  assert.equal(stored.resourcePreference, 'time_quality');
  assert.equal(stored.maxManagedConcurrent, 5);
  assert.equal(submittedOps.length, 2);
  // Both attempts submitted the exact desired final state 'time_quality' (never replaying relative toggle)
  assert.equal(submittedOps[0].ops[0].value, 'time_quality');
  assert.equal(submittedOps[1].ops[0].value, 'time_quality');
  assert.equal(submittedOps[1].expectedRevision, 2);

  // Toggling 'time' while 'time_quality' is active -> 'quality'
  const res2 = await ctrl.clickPreferenceButton('time');
  assert.equal(res2.ok, true);
  assert.equal(stored.resourcePreference, 'quality');

  assert.equal(RESOURCE_PREFERENCE_BUTTONS.length, 4);
  assert.equal(typeof GihWorkModeCard, 'function');
  ctrl.dispose();
});

test('G01: cordis.patch.yml defaults to guided x balanced with maxManagedConcurrent: 10 and keeps legacy enableProactiveHints: false safe', () => {
  const yml = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8');
  assert.match(yml, /resourcePreference:\s*balanced/);
  assert.match(yml, /externalSuggestions:\s*onDemand/);
  assert.match(yml, /advisorSuggestions:\s*onDemand/);
  assert.match(yml, /diagnostics:\s*summary/);
  assert.match(yml, /maxManagedConcurrent:\s*10/);
  assert.doesNotMatch(yml, /orientation:\s*auto/);
  assert.doesNotMatch(yml, /enableProactiveHints:\s*false/);
  // Default runtime values match v3.3.1 defaults
  const fresh = resolveMode({});
  assert.equal(fresh.workMode, 'guided');
  assert.equal(fresh.resourcePreference, 'balanced');
  assert.equal(fresh.orientation, 'on');
  assert.equal(fresh.externalSuggestions, 'onDemand');
  assert.equal(fresh.advisorSuggestions, 'onDemand');
  assert.equal(fresh.diagnostics, 'summary');
  assert.equal(fresh.maxManagedConcurrent, 10);
});

test('Audit Wave 2: GihWorkModeController reload-on-false, pendingChoice reset, slots.inject optional, and createEffectiveSnapshot flags', async () => {
  const { GihWorkModeController, apply } = await import('../../src/client.js');
  const { createEffectiveSnapshot } = await import('../../src/work-mode.js');

  let rev = 1;
  let value = { workMode: 'assisted', resourcePreference: 'balanced' };
  let reloaded = false;
  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { ...value }, revision: rev, writable: true }),
    subscribe: () => () => {},
    reload: async () => {
      reloaded = true;
      rev = 2;
      value = { workMode: 'guided', resourcePreference: 'balanced' };
    },
    mutate: async () => false,
  };

  const ctrl = new GihWorkModeController(scope);
  const res1 = await ctrl.selectMode('autonomous');
  assert.equal(reloaded, true);
  assert.equal(res1.ok, false);
  assert.equal(res1.code, 'REVISION_CONFLICT');
  assert.equal(ctrl.getSnapshot().pendingChoice, 'autonomous');

  // Updating resourcePreference replaces pendingPatch without workMode -> clears stale pendingChoice.
  const res2 = await ctrl.selectPreference('time');
  assert.equal(res2.ok, false);
  assert.equal(ctrl.getSnapshot().pendingChoice, null);
  ctrl.dispose();

  // apply(ctx) works when slots.inject is omitted (only slots.register provided).
  let registered = false;
  const dispose = apply({
    locale: { register: () => () => {}, bind: () => (k) => k },
    configForms: {
      whileServed: (_ids, fn) => fn(),
      get: () => scope,
    },
    slots: {
      register: () => {
        registered = true;
        return () => {};
      },
    },
  });
  assert.equal(registered, true);
  dispose();

  const snap = createEffectiveSnapshot(
    { bootstrapMode: 'dual', enableProactiveHints: false },
    { pendingReload: true, configRevision: 3 }
  );
  assert.equal(snap.pendingReload, true);
  assert.equal(snap.legacyDualNotice, true);
  assert.equal(snap.legacyEnableProactiveHintsNotice, true);
  assert.equal(snap.configRevision, 3);
});

test('G04 UI: GihWorkModeCard structured panel layout, theme-adaptive styles, and clean locales', async () => {
  const React = (await import('react')).default ?? (await import('react'));
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CLIENT_LOCALES } = await import('../../src/client.js');

  for (const [lang, dict] of Object.entries(CLIENT_LOCALES)) {
    for (const [k, v] of Object.entries(dict)) {
      assert.equal(v.includes('\uFFFD'), false, `Mojibake found in CLIENT_LOCALES.${lang}.${k}`);
    }
  }

  const scope = { getSnapshot: () => ({ value: { workMode: 'assisted', resourcePreference: 'time_quality' }, revision: 1, writable: true, available: true }), subscribe: () => () => {} };
  const ctrl = new GihWorkModeController(scope);
  const tZh = (k) => CLIENT_LOCALES.zh[k] ?? k;

  const sumHtml = renderToStaticMarkup(React.createElement(GihWorkModeCard, { controller: ctrl, view: 'summary', t: tZh }));
  assert.ok(sumHtml.includes('辅助 · 时间＋质量'));

  const pageHtml = renderToStaticMarkup(React.createElement(GihWorkModeCard, { controller: ctrl, view: 'page', t: tZh }));
  assert.ok(pageHtml.includes('data-gih-style="work-mode"'));
  assert.ok(pageHtml.includes('class="gih-wm-panel"'));
  assert.ok(pageHtml.includes('class="gih-wm-mode-grid"'));
  assert.ok(pageHtml.includes('class="gih-wm-pref-grid"'));
  assert.ok(pageHtml.includes('class="gih-wm-advanced-grid"'));
  assert.ok(pageHtml.includes('data-gih-current-pill="true"'));
  assert.ok(pageHtml.includes('辅助 · 时间＋质量'));
  const { WORK_MODE_OPTIONS } = await import('../../src/client.js');
  // v3.3.1 default & recommended: guided
  assert.equal(WORK_MODE_OPTIONS.find((o) => o.value === 'guided')?.recommended, true);
  assert.equal(WORK_MODE_OPTIONS.find((o) => o.value === 'assisted')?.recommended, false);
  assert.ok(pageHtml.includes('data-gih-skill-reload-hint="true"'));
  ctrl.dispose();

  // injectL0Overview: false surfaces explicit notice and restores atomically with orientation: 'on'
  let storedL0 = { workMode: 'guided', resourcePreference: 'unknown_future_pref', injectL0Overview: false, orientation: 'auto' };
  let revL0 = 1;
  const writtenOps = [];
  const l0Scope = {
    getSnapshot: () => ({ status: 'ready', value: { ...storedL0 }, revision: revL0, writable: true }),
    subscribe: () => () => {},
    mutate: async (ops) => {
      writtenOps.push(ops);
      for (const op of ops) storedL0[op.path[0]] = op.value;
      revL0 += 1;
      return true;
    },
  };
  const ctrlL0 = new GihWorkModeController(l0Scope);
  assert.equal(ctrlL0.getSnapshot().injectL0Overview, false);
  assert.equal(ctrlL0.getSnapshot().invalidPreferenceNotice, true);
  const l0Html = renderToStaticMarkup(React.createElement(GihWorkModeCard, { controller: ctrlL0, view: 'page', t: tZh }));
  assert.ok(l0Html.includes('data-gih-notice="inject-l0-disabled"'));
  assert.ok(l0Html.includes('data-gih-notice="invalid-preference"'));

  // Updating workMode alone must NOT silently overwrite unknown resourcePreference
  const modeRes = await ctrlL0.selectMode('assisted');
  assert.equal(modeRes.ok, true);
  assert.equal(storedL0.resourcePreference, 'unknown_future_pref');

  // Restoring orientation when injectL0Overview is false updates both in ONE atomic mutate call
  const restoreRes = await ctrlL0.restoreOrientation();
  assert.equal(restoreRes.ok, true);
  assert.equal(storedL0.orientation, 'on');
  assert.equal(storedL0.injectL0Overview, true);
  assert.equal(writtenOps.at(-1).length, 2);

  // Invalid maxManagedConcurrent surfaces validation error
  const badConc = await ctrlL0.updateSettings({ maxManagedConcurrent: 99 });
  assert.equal(badConc.ok, false);
  assert.equal(badConc.code, 'INVALID_MAX_MANAGED_CONCURRENT');
  assert.equal(ctrlL0.getSnapshot().status, 'error');
  ctrlL0.dispose();
});

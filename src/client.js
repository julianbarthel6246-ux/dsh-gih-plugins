/**
 * DSH Dual-Face Client Entry (`exports["./client"]`, GIH-DSH v3.1).
 *
 * 1. Registers the single 3-way "GIH 工作模式" (`autonomous` / `assisted` / `guided`)
 *    settings card into DSH's keyed `plugins.bundle.config` slot (key `@gih-dsh/bundle`)
 *    via `ctx.configForms.whileServed` and `ctx.slots.register`, aligned with real DSH
 *    `ConfigForm` (`mutate` / `set` / `unset` / `getSnapshot` / `subscribe`) on both
 *    DSH 0.3.0-rc.5 and 0.4.0-rc.2.
 * 2. Renders real React elements (`summary` and `page` views) with accessible radio
 *    controls, live store subscription, and explicit error/conflict/read-only states.
 * 3. Preserves the lightweight GIH-DSH DevTools inspector view-model helper.
 */

import * as ReactImport from 'react';
import { resolveMode, validateWorkMode, WORK_MODE_VALUES } from './work-mode.js';

// Static import keeps the source usable as ESM in Node tests and lets the
// DSH client build emit a synchronous require("react") inside the factory.
const ReactRuntime = ReactImport?.default ?? ReactImport ?? null;

export const name = 'gih-dsh-client';
export const NS = 'settings.gih';
export const GIH_SETTINGS_ENTRY_ID = 'gih-dsh';
export const inject = ['slots', 'locale', 'configForms'];

export const CLIENT_LOCALES = Object.freeze({
  zh: Object.freeze({
    title: 'GIH 工作模式',
    summaryDesc: '选择 GIH 初始工具入口档位（自主 / 辅助 / 引导）。',
    effectNote: '选择后将对新会话生效；当前已进行的会话不受影响。关闭请使用插件开关。',
    recommendedBadge: '推荐',
    legacyDualNotice: '当前沿用旧配置（dual），选择以下任一档位后切换。',
    readOnlyNotice: '当前配置为只读或未唯一定位，无法保存修改。',
    unavailableNotice: '该插件当前未加载，暂时无法配置。',
    loadingNotice: '正在加载配置…',
    conflictNotice: '配置已被其他位置更新，已刷新最新值并保留你的待选项，请确认后再保存或放弃。',
    rejectedNotice: '宿主拒绝了本次修改，已保留上次有效配置。',
    invalidNotice: '非法的工作模式值，已保留上次有效状态。',
    savingLabel: '保存中…',
    savedLabel: '已保存（新会话生效）',
    discardLabel: '放弃待选项',
    retryLabel: '按最新配置重试',
    modeAutonomousTitle: '自主',
    modeAutonomousDesc: '需要时自己找工具（初始 1 个入口）',
    modeAssistedTitle: '辅助',
    modeAssistedDesc: '随时查用法、开关工具（初始 3 个入口，推荐）',
    modeGuidedTitle: '引导',
    modeGuidedDesc: '直接提供全部组织工具和可选建议（初始 9 个入口）',
  }),
  en: Object.freeze({
    title: 'GIH Work Mode',
    summaryDesc: 'Choose the initial GIH tool entry mode (Autonomous / Assisted / Guided).',
    effectNote: 'Applies to new sessions; active sessions remain unchanged. Use the plugin toggle to disable.',
    recommendedBadge: 'Recommended',
    legacyDualNotice: 'Currently using legacy configuration (dual). Select a mode below to switch.',
    readOnlyNotice: 'Configuration is read-only or not uniquely located; changes cannot be saved.',
    unavailableNotice: 'This plugin is not loaded, so it cannot be configured right now.',
    loadingNotice: 'Loading settings…',
    conflictNotice: 'Settings changed elsewhere. Reloaded latest revision while keeping your pending choice.',
    rejectedNotice: 'The host rejected this change; previous valid configuration preserved.',
    invalidNotice: 'Invalid work mode value; previous valid state preserved.',
    savingLabel: 'Saving…',
    savedLabel: 'Saved (applies to new sessions)',
    discardLabel: 'Discard pending choice',
    retryLabel: 'Retry on latest revision',
    modeAutonomousTitle: 'Autonomous',
    modeAutonomousDesc: 'Discover tools on demand (1 initial entry)',
    modeAssistedTitle: 'Assisted',
    modeAssistedDesc: 'Inspect usage and toggle tools anytime (3 initial entries, recommended)',
    modeGuidedTitle: 'Guided',
    modeGuidedDesc: 'Expose all organization tools with optional navigation (9 initial entries)',
  }),
});

export const WORK_MODE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'autonomous', titleKey: 'modeAutonomousTitle', descKey: 'modeAutonomousDesc', recommended: false }),
  Object.freeze({ value: 'assisted', titleKey: 'modeAssistedTitle', descKey: 'modeAssistedDesc', recommended: true }),
  Object.freeze({ value: 'guided', titleKey: 'modeGuidedTitle', descKey: 'modeGuidedDesc', recommended: false }),
]);

const DEFAULT_CARD_SNAPSHOT = Object.freeze({
  entryId: GIH_SETTINGS_ENTRY_ID,
  available: true,
  selected: null,
  effectiveWorkMode: 'guided',
  legacyDualNotice: false,
  revision: null,
  writable: true,
  saving: false,
  pendingChoice: null,
  status: 'idle',
  errorCode: null,
  errorMessage: null,
  writeCount: 0,
});

const NOOP_SUBSCRIBE = () => () => {};
const GET_DEFAULT_SNAPSHOT = () => DEFAULT_CARD_SNAPSHOT;
const asAcceptedWorkMode = (value) => (WORK_MODE_VALUES.includes(value) ? value : null);

/**
 * Single-field controller for the 3-way GIH Work Mode selector backed by DSH's
 * `ctx.configForms.get(entryId)` (`ConfigForm<T>`).
 *
 * Aligned with real DSH `ConfigForm`:
 *  - Uses `mutate([{ op: 'set', path: ['workMode'], value: nextMode }], expectedRevision)`
 *    when available (returning `Promise<boolean>`).
 *  - Falls back to 2-argument `set('workMode', nextMode)` only when `mutate` is absent.
 *  - `getSnapshot()` returns a referentially stable frozen snapshot for React `useSyncExternalStore`.
 *  - `false` returns, readback mismatches, read-only/unavailable scopes, and transport errors
 *    never display success; revision conflicts preserve `pendingChoice` and reload the latest revision.
 */
export class GihWorkModeController {
  constructor(scope, { entryId = GIH_SETTINGS_ENTRY_ID, t = null } = {}) {
    this.scope = scope;
    this.entryId = entryId;
    this._t = typeof t === 'function' ? t : (k) => CLIENT_LOCALES.zh[k] ?? k;
    this._listeners = new Set();
    this._unsub = null;
    this._disposed = false;
    this._writeSeq = 0;

    this.subscribe = this.subscribe.bind(this);
    this.getSnapshot = this.getSnapshot.bind(this);

    this.state = {
      entryId,
      available: true,
      selected: null,
      effectiveWorkMode: 'guided',
      legacyDualNotice: false,
      revision: null,
      writable: false,
      saving: false,
      pendingChoice: null,
      status: 'idle', // 'idle' | 'loading' | 'unavailable' | 'saving' | 'saved' | 'readonly' | 'conflict' | 'error'
      errorCode: null,
      errorMessage: null,
      writeCount: 0,
    };
    this._snapshot = Object.freeze({ ...this.state });

    this._syncFromScope();
    if (typeof this.scope?.subscribe === 'function') {
      this._unsub = this.scope.subscribe(() => {
        if (!this._disposed) this._syncFromScope();
      });
    }
  }

  _setState(next) {
    this.state = next;
    this._snapshot = Object.freeze({ ...this.state });
    this._emit();
  }

  _readSnapshot() {
    return typeof this.scope?.getSnapshot === 'function' ? this.scope.getSnapshot() : null;
  }

  _syncFromScope() {
    const snap = this._readSnapshot();
    if (!snap || typeof snap !== 'object') {
      this._setState({
        ...this.state,
        available: false,
        writable: false,
        saving: false,
        status: 'readonly',
        errorCode: 'ENTRY_UNAVAILABLE',
        errorMessage: this._t('readOnlyNotice'),
      });
      return;
    }

    if (snap.status === 'unavailable') {
      this._setState({
        ...this.state,
        available: false,
        writable: false,
        saving: false,
        status: 'unavailable',
        errorCode: 'ENTRY_UNAVAILABLE',
        errorMessage: this._t('unavailableNotice'),
      });
      return;
    }

    if (snap.status === 'loading') {
      this._setState({
        ...this.state,
        available: false,
        writable: false,
        saving: false,
        status: 'loading',
        errorCode: null,
        errorMessage: this._t('loadingNotice'),
      });
      return;
    }

    const value = snap.value ?? {};
    const resolved = resolveMode(value, { strict: false });
    const acceptedWorkMode = asAcceptedWorkMode(value?.workMode);
    const selected = acceptedWorkMode ?? (resolved.legacyDualNotice ? null : asAcceptedWorkMode(resolved.workMode));

    const writable = snap.writable !== false && snap.ambiguous !== true;
    if (this.state.saving) {
      this._setState({ ...this.state, available: true, writable });
      return;
    }

    this._setState({
      ...this.state,
      available: true,
      selected,
      effectiveWorkMode: resolved.workMode,
      legacyDualNotice: resolved.legacyDualNotice,
      revision: snap.revision ?? null,
      writable,
      ...(!writable
        ? {
            status: 'readonly',
            errorCode: snap.ambiguous ? 'ENTRY_AMBIGUOUS' : 'READ_ONLY',
            errorMessage: this._t('readOnlyNotice'),
          }
        : this.state.status === 'readonly' || this.state.status === 'loading' || this.state.status === 'unavailable'
          ? { status: 'idle', errorCode: null, errorMessage: null }
          : {}),
    });
  }

  subscribe(fn) {
    if (this._disposed) return () => {};
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    for (const fn of this._listeners) fn(this._snapshot);
  }

  getSnapshot() {
    return this._snapshot;
  }

  discard() {
    if (this._disposed || this.state.saving) return;
    this._setState({
      ...this.state,
      pendingChoice: null,
      status: this.state.writable ? 'idle' : 'readonly',
      errorCode: this.state.writable ? null : this.state.errorCode,
      errorMessage: this.state.writable ? null : this.state.errorMessage,
    });
  }

  async selectMode(nextMode) {
    if (this._disposed) {
      return { ok: false, code: 'DISPOSED', error: 'Controller is disposed.' };
    }

    const check = validateWorkMode(nextMode);
    if (!check.valid || !check.value) {
      const errorMessage = check.error ?? this._t('invalidNotice');
      this._setState({
        ...this.state,
        status: 'error',
        errorCode: 'INVALID_WORK_MODE',
        errorMessage,
      });
      return { ok: false, code: 'INVALID_WORK_MODE', error: errorMessage };
    }

    if (!this.state.available) {
      const code = this.state.errorCode ?? 'ENTRY_UNAVAILABLE';
      const errorMessage = this.state.errorMessage ?? this._t('unavailableNotice');
      return { ok: false, code, error: errorMessage };
    }

    if (!this.state.writable) {
      const code = this.state.errorCode ?? 'READ_ONLY';
      this._setState({
        ...this.state,
        status: 'readonly',
        errorCode: code,
        errorMessage: this._t('readOnlyNotice'),
      });
      return { ok: false, code, error: this._t('readOnlyNotice') };
    }

    const currentSnap = this._readSnapshot();
    const currentAccepted = currentSnap?.value?.workMode;
    if (
      !this.state.saving &&
      currentAccepted === nextMode &&
      this.state.selected === nextMode &&
      !this.state.legacyDualNotice &&
      this.state.status !== 'conflict'
    ) {
      if (this.state.pendingChoice !== null || this.state.status === 'error') {
        this._setState({
          ...this.state,
          pendingChoice: null,
          status: 'idle',
          errorCode: null,
          errorMessage: null,
        });
      }
      return { ok: true, noop: true, workMode: nextMode, revision: this.state.revision };
    }

    const seq = ++this._writeSeq;
    const expectedRevision = this.state.revision;
    this._setState({
      ...this.state,
      saving: true,
      pendingChoice: nextMode,
      status: 'saving',
      errorCode: null,
      errorMessage: null,
    });

    try {
      let writeResult;
      if (typeof this.scope.mutate === 'function') {
        const ops = [{ op: 'set', path: ['workMode'], value: nextMode }];
        writeResult =
          expectedRevision === null || expectedRevision === undefined
            ? await this.scope.mutate(ops)
            : await this.scope.mutate(ops, expectedRevision);
      } else if (typeof this.scope.set === 'function') {
        writeResult = await this.scope.set('workMode', nextMode);
      } else {
        throw Object.assign(new Error('Settings scope does not support writes.'), { code: 'READ_ONLY' });
      }

      if (this._disposed || seq !== this._writeSeq) {
        return { ok: false, superseded: true, code: 'SUPERSEDED', workMode: nextMode };
      }

      // Real DSH ConfigForm.mutate() and set() return boolean: false means refused / conflict / skipped.
      if (writeResult === false) {
        const latest = this._readSnapshot();
        const latestRev = latest?.revision ?? null;
        const latestValue = latest?.value ?? {};
        const latestResolved = resolveMode(latestValue, { strict: false });
        const latestWritable = latest?.writable !== false && latest?.ambiguous !== true;
        const latestSelected =
          asAcceptedWorkMode(latestValue?.workMode) ??
          (latestResolved.legacyDualNotice ? null : this.state.selected);
        const isConflict = expectedRevision !== null && latestRev !== null && latestRev !== expectedRevision;

        if (isConflict) {
          this._setState({
            ...this.state,
            selected: latestSelected,
            effectiveWorkMode: latestResolved.workMode,
            legacyDualNotice: latestResolved.legacyDualNotice,
            writable: latestWritable,
            revision: latestRev,
            saving: false,
            pendingChoice: nextMode,
            status: 'conflict',
            errorCode: 'REVISION_CONFLICT',
            errorMessage: this._t('conflictNotice'),
          });
          return {
            ok: false,
            code: 'REVISION_CONFLICT',
            pendingChoice: nextMode,
            revision: latestRev,
            error: this._t('conflictNotice'),
          };
        }

        const errCode = !latestWritable
          ? latest?.ambiguous
            ? 'ENTRY_AMBIGUOUS'
            : 'READ_ONLY'
          : 'WRITE_REJECTED';
        const errMsg = !latestWritable ? this._t('readOnlyNotice') : this._t('rejectedNotice');
        this._setState({
          ...this.state,
          selected: latestSelected,
          effectiveWorkMode: latestResolved.workMode,
          legacyDualNotice: latestResolved.legacyDualNotice,
          writable: latestWritable,
          revision: latestRev ?? this.state.revision,
          saving: false,
          pendingChoice: nextMode,
          status: !latestWritable ? 'readonly' : 'error',
          errorCode: errCode,
          errorMessage: errMsg,
        });
        return {
          ok: false,
          code: errCode,
          pendingChoice: nextMode,
          revision: this.state.revision,
          error: errMsg,
        };
      }

      const afterSnap = this._readSnapshot();
      const acceptedValue = afterSnap?.value?.workMode;
      const acceptedRev = afterSnap?.revision ?? expectedRevision;

      if (acceptedValue !== nextMode) {
        const errorMessage = `Host accepted '${String(acceptedValue)}' instead of '${nextMode}'.`;
        this._setState({
          ...this.state,
          saving: false,
          pendingChoice: nextMode,
          status: 'error',
          errorCode: 'HOST_READBACK_MISMATCH',
          errorMessage,
        });
        return { ok: false, code: 'HOST_READBACK_MISMATCH', error: errorMessage };
      }

      this._setState({
        ...this.state,
        selected: acceptedValue,
        effectiveWorkMode: acceptedValue,
        legacyDualNotice: false,
        revision: acceptedRev,
        saving: false,
        pendingChoice: null,
        status: 'saved',
        errorCode: null,
        errorMessage: null,
        writeCount: this.state.writeCount + 1,
      });
      return { ok: true, noop: false, workMode: acceptedValue, revision: acceptedRev };
    } catch (err) {
      if (this._disposed || seq !== this._writeSeq) {
        return { ok: false, superseded: true, code: 'SUPERSEDED', workMode: nextMode };
      }
      const code = err?.code || 'WRITE_FAILED';
      if (code === 'REVISION_CONFLICT') {
        const latest = this._readSnapshot();
        const latestValue = latest?.value ?? {};
        const latestResolved = resolveMode(latestValue, { strict: false });
        const latestWritable = latest?.writable !== false && latest?.ambiguous !== true;
        const latestSelected =
          asAcceptedWorkMode(latestValue?.workMode) ??
          (latestResolved.legacyDualNotice ? null : this.state.selected);
        this._setState({
          ...this.state,
          selected: latestSelected,
          effectiveWorkMode: latestResolved.workMode,
          legacyDualNotice: latestResolved.legacyDualNotice,
          writable: latestWritable,
          revision: latest?.revision ?? this.state.revision,
          saving: false,
          pendingChoice: nextMode,
          status: 'conflict',
          errorCode: 'REVISION_CONFLICT',
          errorMessage: this._t('conflictNotice'),
        });
        return {
          ok: false,
          code: 'REVISION_CONFLICT',
          pendingChoice: nextMode,
          revision: this.state.revision,
          error: this.state.errorMessage,
        };
      }

      const errorMessage = err instanceof Error ? err.message : String(err);
      this._setState({
        ...this.state,
        saving: false,
        pendingChoice: null,
        status: code === 'READ_ONLY' ? 'readonly' : 'error',
        errorCode: code,
        errorMessage,
      });
      return { ok: false, code, error: errorMessage };
    }
  }

  inject() {
    return {
      hooks: { gihWorkMode: this },
      options: WORK_MODE_OPTIONS,
      selectMode: (mode) => this.selectMode(mode),
      discard: () => this.discard(),
      getSnapshot: this.getSnapshot,
      subscribe: this.subscribe,
    };
  }

  dispose() {
    this._disposed = true;
    this._writeSeq += 1;
    const unsub = this._unsub;
    this._unsub = null;
    this._listeners.clear();
    if (typeof unsub === 'function') unsub();
  }
}

/**
 * Real React component rendered by DSH's `plugins.bundle.config` slot (`summary` and `page` views).
 * Subscribes to the injected `GihWorkModeController` store with unconditional Hooks
 * and renders an accessible 3-way radiogroup (`autonomous` / `assisted` / `guided`).
 */
export function GihWorkModeCard(props = {}) {
  const R = props.React ?? ReactRuntime;
  if (!R || typeof R.createElement !== 'function') {
    throw new Error('GihWorkModeCard requires React to render.');
  }

  const t = typeof props.t === 'function' ? props.t : (k) => CLIENT_LOCALES.zh[k] ?? k;
  const headingId = typeof R.useId === 'function' ? R.useId() : 'gih-work-mode';

  const sub =
    typeof props.controller?.subscribe === 'function'
      ? props.controller.subscribe
      : typeof props.subscribe === 'function'
        ? props.subscribe
        : NOOP_SUBSCRIBE;
  const getSnap =
    typeof props.controller?.getSnapshot === 'function'
      ? props.controller.getSnapshot
      : typeof props.getSnapshot === 'function'
        ? props.getSnapshot
        : GET_DEFAULT_SNAPSHOT;

  const storeSnap =
    typeof R.useSyncExternalStore === 'function'
      ? R.useSyncExternalStore(sub, getSnap, getSnap)
      : getSnap();

  const snap = typeof props.useGihWorkMode === 'function' ? props.useGihWorkMode((s) => s) : storeSnap;
  const state = snap && typeof snap === 'object' ? snap : DEFAULT_CARD_SNAPSHOT;

  const onSelect =
    typeof props.selectMode === 'function'
      ? props.selectMode
      : typeof props.controller?.selectMode === 'function'
        ? (mode) => props.controller.selectMode(mode)
        : () => {};
  const onDiscard =
    typeof props.discard === 'function'
      ? props.discard
      : typeof props.controller?.discard === 'function'
        ? () => props.controller.discard()
        : null;

  if (props.view === 'summary') {
    const activeOpt = WORK_MODE_OPTIONS.find((o) => o.value === state.selected);
    const modeLabel = activeOpt ? t(activeOpt.titleKey) : state.legacyDualNotice ? 'dual' : t('summaryDesc');
    return R.createElement(
      'span',
      { 'data-gih-view': 'summary', 'data-gih-mode': state.selected ?? '' },
      activeOpt ? `${t('summaryDesc')} (${modeLabel})` : t('summaryDesc')
    );
  }

  const isDisabled = state.available === false || state.writable === false || state.saving === true;
  const groupName = `${headingId}-work-mode`;

  const optionNodes = WORK_MODE_OPTIONS.map((opt) => {
    const checked = state.selected === opt.value;
    const isPending = state.pendingChoice === opt.value;
    const inputId = `${headingId}-${opt.value}`;
    return R.createElement(
      'label',
      {
        key: opt.value,
        htmlFor: inputId,
        'data-gih-option': opt.value,
        'data-selected': checked ? 'true' : 'false',
        'data-pending': isPending ? 'true' : 'false',
      },
      R.createElement('input', {
        id: inputId,
        type: 'radio',
        name: groupName,
        value: opt.value,
        checked,
        disabled: isDisabled,
        onChange: () => {
          onSelect(opt.value);
        },
      }),
      R.createElement(
        'span',
        null,
        R.createElement('strong', null, t(opt.titleKey)),
        opt.recommended ? R.createElement('span', { 'data-gih-badge': 'recommended' }, ` ${t('recommendedBadge')}`) : null,
        R.createElement('span', { 'data-gih-desc': opt.value }, ` — ${t(opt.descKey)}`)
      )
    );
  });

  const notices = [];
  if (state.legacyDualNotice) {
    notices.push(R.createElement('p', { key: 'dual', role: 'status', 'data-gih-notice': 'legacy-dual' }, t('legacyDualNotice')));
  }
  if (state.status === 'saving') {
    notices.push(R.createElement('p', { key: 'saving', role: 'status', 'data-gih-status': 'saving' }, t('savingLabel')));
  } else if (state.status === 'saved') {
    notices.push(R.createElement('p', { key: 'saved', role: 'status', 'data-gih-status': 'saved' }, t('savedLabel')));
  } else if (state.status === 'readonly' || state.status === 'unavailable' || state.status === 'loading') {
    notices.push(
      R.createElement(
        'p',
        { key: 'state', role: 'status', 'data-gih-status': state.status },
        state.errorMessage ?? t(state.status === 'unavailable' ? 'unavailableNotice' : state.status === 'loading' ? 'loadingNotice' : 'readOnlyNotice')
      )
    );
  } else if (state.status === 'conflict') {
    notices.push(
      R.createElement(
        'div',
        { key: 'conflict', role: 'alert', 'data-gih-status': 'conflict' },
        R.createElement('p', null, state.errorMessage ?? t('conflictNotice')),
        state.pendingChoice
          ? R.createElement(
              'button',
              {
                type: 'button',
                'data-gih-action': 'retry',
                onClick: () => {
                  onSelect(state.pendingChoice);
                },
              },
              t('retryLabel')
            )
          : null,
        onDiscard
          ? R.createElement(
              'button',
              {
                type: 'button',
                'data-gih-action': 'discard',
                onClick: () => {
                  onDiscard();
                },
              },
              t('discardLabel')
            )
          : null
      )
    );
  } else if (state.status === 'error') {
    notices.push(
      R.createElement(
        'p',
        { key: 'error', role: 'alert', 'data-gih-status': 'error' },
        state.errorMessage ?? t('rejectedNotice')
      )
    );
  }

  return R.createElement(
    'section',
    {
      'data-gih-view': 'page',
      'data-gih-entry': state.entryId ?? GIH_SETTINGS_ENTRY_ID,
      'aria-labelledby': `${headingId}-title`,
    },
    R.createElement('h3', { id: `${headingId}-title` }, t('title')),
    R.createElement('p', { id: `${headingId}-note` }, t('effectNote')),
    R.createElement(
      'fieldset',
      {
        role: 'radiogroup',
        'aria-labelledby': `${headingId}-title`,
        'aria-describedby': `${headingId}-note`,
        disabled: isDisabled,
      },
      R.createElement('legend', null, t('title')),
      ...optionNodes
    ),
    ...notices
  );
}

/**
 * Preserved DevTools inspector view-model helper.
 */
export function buildInspectorViewModel(runtimeSnapshot = {}) {
  const {
    totalCapabilities = 0,
    domainCount = 0,
    knowledgeEntries = 0,
    disciplineCount = 9,
    skillsCount = 0,
    activeTools = [],
    ephemeralTools = [],
    nodeCount = 0,
    blackboardCount = 0,
    ledgerEvents = 0,
    guard = {},
  } = runtimeSnapshot;

  return {
    tabId: 'gih-dsh-inspector',
    title: 'GIH-DSH Open World',
    sections: [
      {
        id: 'capabilities',
        label: 'Open Capability Space',
        summary: `${totalCapabilities} capabilities across ${domainCount} domains`,
      },
      {
        id: 'topology',
        label: 'Active Organization',
        activeTools,
        ephemeralTools,
        nodeCount,
        blackboardCount,
      },
      {
        id: 'knowledge',
        label: 'Organization Knowledge',
        summary: `${knowledgeEntries} entries across ${disciplineCount} disciplines (${skillsCount} skills)`,
      },
      {
        id: 'guard',
        label: 'Guard & Budget',
        status: guard,
        ledgerEvents,
      },
    ],
  };
}

/**
 * Mount the GIH Work Mode settings card into DSH's keyed `plugins.bundle.config`
 * slot while the host serves `gih-dsh`, and register the optional DevTools tab
 * if available. `plugins.item` is reserved for DSH's own official settings pages
 * and is never rendered on a third-party bundle's detail page.
 */
export function apply(ctx) {
  const disposers = [];
  const disposeAll = () => {
    for (const d of disposers.splice(0).reverse()) d();
  };
  const getSvc = (svcName) => (typeof ctx?.get === 'function' ? ctx.get(svcName) : ctx?.[svcName]);
  const localeSvc = getSvc('locale');
  const configFormsSvc = getSvc('configForms');
  const slotsSvc = getSvc('slots');

  if (localeSvc?.register) {
    const disposeLocale = localeSvc.register(NS, CLIENT_LOCALES);
    if (typeof disposeLocale === 'function') disposers.push(disposeLocale);
  }

  if (configFormsSvc?.whileServed && configFormsSvc?.get && slotsSvc?.register) {
    const t = typeof localeSvc?.bind === 'function' ? localeSvc.bind(NS) : (k) => CLIENT_LOCALES.zh[k] ?? k;
    const scope = configFormsSvc.get(GIH_SETTINGS_ENTRY_ID);
    const controller = new GihWorkModeController(scope, { entryId: GIH_SETTINGS_ENTRY_ID, t });
    disposers.push(() => controller.dispose());
    const face = controller.inject();

    const mountPage = () =>
      configFormsSvc.whileServed([GIH_SETTINGS_ENTRY_ID], () =>
        slotsSvc.inject('plugins.bundle.config', () =>
          slotsSvc.register(
            {
              name: 'plugins.bundle.config',
              key: '@gih-dsh/bundle',
              locale: NS,
              inject: () => face,
            },
            GihWorkModeCard
          )
        )
      );

    if (typeof ctx.effect === 'function') {
      ctx.effect(mountPage, 'gih-dsh-client: work-mode settings page');
      ctx.effect(() => disposeAll, 'gih-dsh-client: cleanup');
    } else {
      const disposePage = mountPage();
      if (typeof disposePage === 'function') disposers.push(disposePage);
    }
  } else if (ctx?.slots?.inject) {
    const d = ctx.slots.inject('devtools.bottom.tab', {
      id: 'gih-dsh-inspector',
      title: 'GIH-DSH',
      render: (props) => buildInspectorViewModel(props?.runtimeSnapshot),
    });
    if (typeof d === 'function') disposers.push(d);
  }

  return disposeAll;
}

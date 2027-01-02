/**
 * DSH Dual-Face Client Entry (`exports["./client"]`, GIH-DSH v3.3).
 *
 * 1. Registers the 2-row GIH settings card into DSH's keyed `plugins.bundle.config`
 *    slot (key `@gih-dsh/bundle`) via `ctx.configForms.whileServed` and `ctx.slots.register`,
 *    aligned with real DSH `ConfigForm` on both DSH 0.3.0-rc.5 and 0.4.0-rc.2.
 *    - Row 1: Work Mode (`autonomous` / `assisted` / `guided`)
 *    - Row 2: Resource Preference (4 buttons: `economy`, `balanced`, `time`, `quality`,
 *      with simultaneous `time` + `quality` -> `time_quality`, exact 5x4 transition table)
 *    - Collapsible Advanced section: `orientation`, `externalSuggestions`,
 *      `advisorSuggestions`, `diagnostics`, `maxManagedConcurrent`, plus legacy
 *      `enableProactiveHints:false` migration notice.
 * 2. Atomic `scope.mutate(ops, expectedRevision)` with conflict reload (submitting desired
 *    final state rather than replaying relative toggles), out-of-order discard, and
 *    single-field `scope.set` fallback.
 * 3. Preserves the lightweight GIH-DSH DevTools inspector view-model helper.
 */

import * as ReactImport from 'react';
import { resolveMode, validateWorkMode, WORK_MODE_VALUES } from './work-mode.js';
import {
  RESOURCE_PREFERENCE_VALUES,
  PREFERENCE_BUTTON_ACTIONS,
  ORIENTATION_VALUES,
  EXTERNAL_SUGGESTIONS_VALUES,
  ADVISOR_SUGGESTIONS_VALUES,
  DIAGNOSTICS_VALUES,
  RUNTIME_INTEGRATION_VALUES,
  RUNTIME_HINTS_VALUES,
  PROJECT_MEMORY_VALUES,
  LOCAL_TRACE_VALUES,
  TOOL_NAMING_VALUES,
  MAX_MANAGED_CONCURRENT_LIMITS,
  nextResourcePreference,
  getPreferenceObjectives,
  resolveExplorationSettings,
  validateResourcePreference,
  validateOrientation,
  validateExternalSuggestions,
  validateAdvisorSuggestions,
  validateDiagnostics,
  validateRuntimeIntegration,
  validateRuntimeHints,
  validateProjectMemory,
  validateLocalTrace,
  validateToolNaming,
  validateMaxManagedConcurrent,
} from './exploration-policy.js';

const ReactRuntime = ReactImport?.default ?? ReactImport ?? null;

export const name = 'gih-dsh-client';
export const NS = 'settings.gih';
export const GIH_SETTINGS_ENTRY_ID = 'gih-dsh';
export const inject = ['slots', 'locale', 'configForms'];

export const CLIENT_LOCALES = Object.freeze({
  zh: Object.freeze({
    title: 'GIH 工作模式',
    preferenceTitle: '资源偏好',
    preferenceDesc: '需要取舍时优先考虑什么（时间与质量可同时选中）。',
    summaryDesc: '选择 GIH 工作模式与资源偏好。',
    effectNote: '已保存设置将对下个新会话生效；当前已进行的 Agent 快照不受影响。关闭请使用插件开关。',
    activeStateUnknown: '当前会话生效值：未知（新设置将在下个新会话生效）',
    recommendedBadge: '推荐',
    legacyDualNotice: '当前沿用旧配置（dual），选择以下任一档位后切换；更改偏好不会自动覆盖 dual。',
    legacyProactiveNotice: '检测到旧配置 enableProactiveHints=false，首轮说明当前处于静默。',
    injectL0DisabledNotice: '当前配置 injectL0Overview=false，首轮能力说明已强制关闭；恢复开启时将同时改为 true（同一事务提交）。',
    invalidPrefNotice: '检测到未知的 resourcePreference 配置值，已按均衡解释但不会自动覆盖原值。',
    skillReloadHint: '自主档与辅助/引导档之间切换技能注册需重载插件（pendingReload）后完全一致。',
    recoverOrientationLabel: '恢复一次简短首轮说明',
    readOnlyNotice: '当前配置为只读或未唯一定位，无法保存修改。',
    unavailableNotice: '该插件当前未加载，暂时无法配置。',
    loadingNotice: '正在加载配置…',
    conflictNotice: '配置已被其他位置更新，已刷新最新值并保留你的目标选项，请确认后再保存或放弃。',
    rejectedNotice: '宿主拒绝了本次修改，已保留上次有效配置。',
    invalidNotice: '非法的配置值，已保留上次有效状态。',
    savingLabel: '保存中…',
    savedLabel: '已保存，下个新会话生效',
    discardLabel: '放弃待选项',
    retryLabel: '按最新配置重试',
    modeAutonomousTitle: '自主',
    modeAutonomousDesc: '需要时自己找工具（初始 1 个入口）',
    modeAssistedTitle: '辅助',
    modeAssistedDesc: '随时查用法、开关工具（初始 3 个入口）',
    modeGuidedTitle: '引导',
    modeGuidedDesc: '直接提供全部组织工具和可选建议（初始 9 个入口，推荐）',
    prefEconomyTitle: '节约',
    prefBalancedTitle: '均衡',
    prefTimeTitle: '时间',
    prefQualityTitle: '质量',
    prefTimeQualityTitle: '时间＋质量',
    modeSectionHint: '控制初始向模型暴露的工具入口数量，可随时按需扩展或收起。',
    prefEconomyHint: '节约 · 降低边际费用、冗余调用与上下文负担，不省略必要验证。',
    prefBalancedHint: '均衡 · 在用途、剩余时间与资源间自主权衡。',
    prefTimeHint: '时间优先 · 可能多用计算以缩短等待，不保证加速，不放宽硬边界。',
    prefQualityHint: '质量优先 · 扩大有效方案与反例检查，不保证改进，不无限精修。',
    prefTimeQualityHint: '时间＋质量 · 在已有预算内用更多计算减少等待，保留关键验证（可能多用计算，不保证改进）。',
    advancedToggle: '高级设置',
    orientationLabel: '首轮能力说明',
    externalLabel: '外部资料建议（不授网权）',
    advisorLabel: '独立顾问建议（不自动派工）',
    diagnosticsLabel: '会话诊断摘要（仅内存）',
    runtimeIntegrationLabel: '原生执行接入（保护为可选）',
    runtimeHintsLabel: '任务中动态提示',
    projectMemoryLabel: '跨会话项目记忆（默认关闭）',
    localTraceLabel: '本地脱敏轨迹',
    toolNamingLabel: '工具命名策略',
    optProtect: '保护 (protect)',
    optObserve: '仅观察 (observe)',
    optProject: '按项目启用 (project)',
    optSession: '当前会话 (session)',
    optPrefixed: '强制 gih_ 前缀 (prefixed)',
    concurrentLabel: '受管并发上限（0–16，含顾问）',
    optAuto: '自动 (auto)',
    optOn: '开启 (on)',
    optOff: '关闭 (off)',
    optOnDemand: '按需 (onDemand)',
    optSummary: '摘要 (summary)',
  }),
  en: Object.freeze({
    title: 'GIH Work Mode',
    preferenceTitle: 'Resource Preference',
    preferenceDesc: 'Choose what to prioritize under trade-offs (Time and Quality can both be selected).',
    summaryDesc: 'Choose GIH work mode and resource preference.',
    effectNote: 'Saved changes apply to the next new session; active Agent snapshots remain unchanged.',
    activeStateUnknown: 'Active session snapshot: unknown (saved changes apply to the next new session)',
    recommendedBadge: 'Recommended',
    legacyDualNotice: 'Using legacy configuration (dual). Changing preference alone preserves dual.',
    legacyProactiveNotice: 'Legacy enableProactiveHints=false detected; first-turn orientation is currently silent.',
    injectL0DisabledNotice: 'injectL0Overview=false currently suppresses first-turn orientation; enabling orientation will set injectL0Overview=true atomically.',
    invalidPrefNotice: 'Unknown resourcePreference value detected; interpreted as balanced without silently overwriting stored config.',
    skillReloadHint: 'Switching skill registration between Autonomous and Assisted/Guided requires a host reload (pendingReload) to take full effect.',
    recoverOrientationLabel: 'Restore brief first-turn orientation',
    readOnlyNotice: 'Configuration is read-only or not uniquely located; changes cannot be saved.',
    unavailableNotice: 'This plugin is not loaded, so it cannot be configured right now.',
    loadingNotice: 'Loading settings…',
    conflictNotice: 'Settings changed elsewhere. Reloaded latest revision while keeping your desired selection.',
    rejectedNotice: 'The host rejected this change; previous valid configuration preserved.',
    invalidNotice: 'Invalid configuration value; previous valid state preserved.',
    savingLabel: 'Saving…',
    savedLabel: 'Saved, applies to next new session',
    discardLabel: 'Discard pending choice',
    retryLabel: 'Retry on latest revision',
    modeAutonomousTitle: 'Autonomous',
    modeAutonomousDesc: 'Discover tools on demand (1 initial entry)',
    modeAssistedTitle: 'Assisted',
    modeAssistedDesc: 'Inspect usage and toggle tools anytime (3 initial entries)',
    modeGuidedTitle: 'Guided',
    modeGuidedDesc: 'Expose all organization tools with optional navigation (9 initial entries, recommended)',
    prefEconomyTitle: 'Economy',
    prefBalancedTitle: 'Balanced',
    prefTimeTitle: 'Time',
    prefQualityTitle: 'Quality',
    prefTimeQualityTitle: 'Time + Quality',
    modeSectionHint: 'Controls how many tool entries are exposed initially; expandable on demand.',
    prefEconomyHint: 'Economy · Reduce redundant calls and context overhead without skipping required checks.',
    prefBalancedHint: 'Balanced · Balance task value, waiting time, and resource usage.',
    prefTimeHint: 'Time · May spend more compute to reduce waiting; speedup is not guaranteed.',
    prefQualityHint: 'Quality · Explore alternatives and disconfirming checks; improvement is not guaranteed.',
    prefTimeQualityHint: 'Time + Quality · Spend more compute within budget to reduce waiting while keeping required checks.',
    advancedToggle: 'Advanced Settings',
    orientationLabel: 'First-turn orientation',
    externalLabel: 'External suggestions (no network permission)',
    advisorLabel: 'Advisor suggestions (no auto-spawn)',
    diagnosticsLabel: 'Session diagnostics (memory only)',
    runtimeIntegrationLabel: 'Native runtime integration',
    runtimeHintsLabel: 'Mid-task dynamic hints',
    projectMemoryLabel: 'Cross-session project memory',
    localTraceLabel: 'Local redacted trace',
    toolNamingLabel: 'Tool naming policy',
    optProtect: 'Protect (protect)',
    optObserve: 'Observe (observe)',
    optProject: 'Project (project)',
    optSession: 'Session (session)',
    optPrefixed: 'Prefixed (gih_)',
    concurrentLabel: 'Max managed concurrency (0–16, incl. advisors)',
    optAuto: 'Auto',
    optOn: 'On',
    optOff: 'Off',
    optOnDemand: 'On demand',
    optSummary: 'Summary',
  }),
});

export const WORK_MODE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'autonomous', titleKey: 'modeAutonomousTitle', descKey: 'modeAutonomousDesc', recommended: false }),
  Object.freeze({ value: 'assisted', titleKey: 'modeAssistedTitle', descKey: 'modeAssistedDesc', recommended: false }),
  Object.freeze({ value: 'guided', titleKey: 'modeGuidedTitle', descKey: 'modeGuidedDesc', recommended: true }),
]);

export const RESOURCE_PREFERENCE_BUTTONS = Object.freeze([
  Object.freeze({ action: 'economy', titleKey: 'prefEconomyTitle' }),
  Object.freeze({ action: 'balanced', titleKey: 'prefBalancedTitle' }),
  Object.freeze({ action: 'time', titleKey: 'prefTimeTitle' }),
  Object.freeze({ action: 'quality', titleKey: 'prefQualityTitle' }),
]);

const PREF_HINT_KEYS = Object.freeze({
  economy: 'prefEconomyHint',
  balanced: 'prefBalancedHint',
  time: 'prefTimeHint',
  quality: 'prefQualityHint',
  time_quality: 'prefTimeQualityHint',
});

const DEFAULT_CARD_SNAPSHOT = Object.freeze({
  entryId: GIH_SETTINGS_ENTRY_ID,
  available: true,
  selected: null,
  effectiveWorkMode: 'guided',
  resourcePreference: 'balanced',
  objectives: Object.freeze([]),
  orientation: 'on',
  externalSuggestions: 'onDemand',
  advisorSuggestions: 'onDemand',
  diagnostics: 'summary',
  runtimeIntegration: 'observe',
  runtimeHints: 'auto',
  projectMemory: 'off',
  localTrace: 'session',
  toolNaming: 'auto',
  maxManagedConcurrent: MAX_MANAGED_CONCURRENT_LIMITS.default,
  injectL0Overview: true,
  invalidPreferenceNotice: false,
  legacyDualNotice: false,
  legacyEnableProactiveHintsNotice: false,
  revision: null,
  writable: true,
  saving: false,
  pendingChoice: null,
  pendingPatch: null,
  status: 'idle',
  errorCode: null,
  errorMessage: null,
  writeCount: 0,
});

const NOOP_SUBSCRIBE = () => () => {};
const GET_DEFAULT_SNAPSHOT = () => DEFAULT_CARD_SNAPSHOT;
const asAcceptedWorkMode = (value) => (WORK_MODE_VALUES.includes(value) ? value : null);
const asAcceptedPreference = (value) => (RESOURCE_PREFERENCE_VALUES.includes(value) ? value : 'balanced');

export function isPreferenceButtonPressed(currentPreference, action) {
  const pref = asAcceptedPreference(currentPreference);
  if (action === 'economy') return pref === 'economy';
  if (action === 'balanced') return pref === 'balanced';
  if (action === 'time') return pref === 'time' || pref === 'time_quality';
  if (action === 'quality') return pref === 'quality' || pref === 'time_quality';
  return false;
}

/**
 * Controller for the 2-row GIH Work Mode + Resource Preference + Advanced settings card,
 * backed by DSH's `ctx.configForms.get(entryId)` (`ConfigForm<T>`).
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
      ...DEFAULT_CARD_SNAPSHOT,
      entryId,
      writable: false,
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

  _extractFromValue(value = {}) {
    const resolved = resolveMode(value, { strict: false });
    const acceptedWorkMode = asAcceptedWorkMode(value?.workMode);
    const selected = acceptedWorkMode ?? (resolved.legacyDualNotice ? null : asAcceptedWorkMode(resolved.workMode));
    return {
      selected,
      effectiveWorkMode: resolved.workMode,
      resourcePreference: resolved.resourcePreference,
      objectives: Object.freeze([...resolved.objectives]),
      orientation: resolved.orientation,
      externalSuggestions: resolved.externalSuggestions,
      advisorSuggestions: resolved.advisorSuggestions,
      diagnostics: resolved.diagnostics,
      runtimeIntegration: resolved.runtimeIntegration ?? 'observe',
      runtimeHints: resolved.runtimeHints ?? 'auto',
      projectMemory: resolved.projectMemory ?? 'off',
      localTrace: resolved.localTrace ?? 'session',
      toolNaming: resolved.toolNaming ?? 'auto',
      maxManagedConcurrent: resolved.maxManagedConcurrent,
      injectL0Overview: value?.injectL0Overview !== false,
      invalidPreferenceNotice:
        value?.resourcePreference !== undefined &&
        value?.resourcePreference !== null &&
        value?.resourcePreference !== '' &&
        !RESOURCE_PREFERENCE_VALUES.includes(value.resourcePreference),
      legacyDualNotice: resolved.legacyDualNotice,
      legacyEnableProactiveHintsNotice: resolved.legacyEnableProactiveHintsNotice,
    };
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

    const extracted = this._extractFromValue(snap.value ?? {});
    const writable = snap.writable !== false && snap.ambiguous !== true;
    if (this.state.saving) {
      this._setState({ ...this.state, available: true, writable });
      return;
    }

    this._setState({
      ...this.state,
      ...extracted,
      available: true,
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
      pendingPatch: null,
      status: this.state.writable ? 'idle' : 'readonly',
      errorCode: this.state.writable ? null : this.state.errorCode,
      errorMessage: this.state.writable ? null : this.state.errorMessage,
    });
  }

  _validatePatch(patch) {
    if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) {
      return { valid: false, code: 'INVALID_PATCH', error: this._t('invalidNotice') };
    }
    const validators = {
      workMode: [validateWorkMode, 'INVALID_WORK_MODE', (c) => c.valid && Boolean(c.value)],
      resourcePreference: [validateResourcePreference, 'INVALID_RESOURCE_PREFERENCE', (c) => c.valid && Boolean(c.value)],
      orientation: [validateOrientation, 'INVALID_ORIENTATION', (c) => c.valid && Boolean(c.value)],
      externalSuggestions: [validateExternalSuggestions, 'INVALID_EXTERNAL_SUGGESTIONS', (c) => c.valid && Boolean(c.value)],
      advisorSuggestions: [validateAdvisorSuggestions, 'INVALID_ADVISOR_SUGGESTIONS', (c) => c.valid && Boolean(c.value)],
      diagnostics: [validateDiagnostics, 'INVALID_DIAGNOSTICS', (c) => c.valid && Boolean(c.value)],
      runtimeIntegration: [validateRuntimeIntegration, 'INVALID_RUNTIME_INTEGRATION', (c) => c.valid && Boolean(c.value)],
      runtimeHints: [validateRuntimeHints, 'INVALID_RUNTIME_HINTS', (c) => c.valid && Boolean(c.value)],
      projectMemory: [validateProjectMemory, 'INVALID_PROJECT_MEMORY', (c) => c.valid && Boolean(c.value)],
      localTrace: [validateLocalTrace, 'INVALID_LOCAL_TRACE', (c) => c.valid && Boolean(c.value)],
      toolNaming: [validateToolNaming, 'INVALID_TOOL_NAMING', (c) => c.valid && Boolean(c.value)],
      maxManagedConcurrent: [validateMaxManagedConcurrent, 'INVALID_MAX_MANAGED_CONCURRENT', (c) => c.valid && c.value !== undefined],
      injectL0Overview: [(v) => ({ valid: typeof v === 'boolean' }), 'INVALID_INJECT_L0', (c) => c.valid],
    };
    for (const [k, v] of Object.entries(patch)) {
      const rule = validators[k];
      if (!rule) return { valid: false, code: 'UNKNOWN_SETTING', error: `Unknown setting '${k}'.` };
      const [fn, code, isOk] = rule;
      const check = fn(v);
      if (!isOk(check)) return { valid: false, code, error: check.error ?? this._t('invalidNotice') };
    }
    return { valid: true };
  }

  /**
   * Commit a validated absolute patch atomically via `scope.mutate(ops, expectedRevision)`
   * (or single-field `scope.set` when `mutate` is unavailable).
   */
  async updateSettings(patch) {
    if (this._disposed) {
      return { ok: false, code: 'DISPOSED', error: 'Controller is disposed.' };
    }

    const validation = this._validatePatch(patch);
    if (!validation.valid) {
      this._setState({
        ...this.state,
        status: 'error',
        errorCode: validation.code,
        errorMessage: validation.error,
      });
      return { ok: false, code: validation.code, error: validation.error };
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

    const entries = Object.entries(patch);
    const currentSnap = this._readSnapshot();
    const currentVal = currentSnap?.value ?? {};
    const isNoop =
      !this.state.saving &&
      this.state.status !== 'conflict' &&
      entries.every(([k, v]) => currentVal[k] === v) &&
      !(Object.hasOwn(patch, 'workMode') && this.state.legacyDualNotice);

    if (isNoop) {
      if (this.state.pendingChoice !== null || this.state.pendingPatch !== null || this.state.status === 'error') {
        this._setState({
          ...this.state,
          pendingChoice: null,
          pendingPatch: null,
          status: 'idle',
          errorCode: null,
          errorMessage: null,
        });
      }
      return { ok: true, noop: true, ...patch, revision: this.state.revision };
    }

    if (typeof this.scope.mutate !== 'function' && entries.length > 1) {
      const errorMessage = 'Atomic multi-field update requires ConfigForm.mutate.';
      this._setState({
        ...this.state,
        status: 'error',
        errorCode: 'ATOMIC_MUTATE_UNAVAILABLE',
        errorMessage,
      });
      return { ok: false, code: 'ATOMIC_MUTATE_UNAVAILABLE', error: errorMessage };
    }

    const seq = ++this._writeSeq;
    const expectedRevision = this.state.revision;
    const pendingChoice = Object.hasOwn(patch, 'workMode') ? patch.workMode : null;
    this._setState({
      ...this.state,
      saving: true,
      pendingChoice,
      pendingPatch: Object.freeze({ ...patch }),
      status: 'saving',
      errorCode: null,
      errorMessage: null,
    });

    try {
      let writeResult;
      if (typeof this.scope.mutate === 'function') {
        const ops = entries.map(([k, v]) => ({ op: 'set', path: [k], value: v }));
        writeResult =
          expectedRevision === null || expectedRevision === undefined
            ? await this.scope.mutate(ops)
            : await this.scope.mutate(ops, expectedRevision);
      } else if (typeof this.scope.set === 'function') {
        const [[k, v]] = entries;
        writeResult = await this.scope.set(k, v);
      } else {
        throw Object.assign(new Error('Settings scope does not support writes.'), { code: 'READ_ONLY' });
      }

      if (this._disposed || seq !== this._writeSeq) {
        return { ok: false, superseded: true, code: 'SUPERSEDED', ...patch };
      }

      if (writeResult === false) {
        if (typeof this.scope.reload === 'function') {
          await this.scope.reload();
          if (this._disposed || seq !== this._writeSeq) {
            return { ok: false, superseded: true, code: 'SUPERSEDED', ...patch };
          }
        }
        const latest = this._readSnapshot();
        const latestRev = latest?.revision ?? null;
        const latestExtracted = this._extractFromValue(latest?.value ?? {});
        const latestWritable = latest?.writable !== false && latest?.ambiguous !== true;
        const isConflict = expectedRevision !== null && latestRev !== null && latestRev !== expectedRevision;

        if (isConflict) {
          this._setState({
            ...this.state,
            ...latestExtracted,
            writable: latestWritable,
            revision: latestRev,
            saving: false,
            pendingChoice,
            pendingPatch: Object.freeze({ ...patch }),
            status: 'conflict',
            errorCode: 'REVISION_CONFLICT',
            errorMessage: this._t('conflictNotice'),
          });
          return {
            ok: false,
            code: 'REVISION_CONFLICT',
            pendingChoice,
            pendingPatch: { ...patch },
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
          ...latestExtracted,
          writable: latestWritable,
          revision: latestRev ?? this.state.revision,
          saving: false,
          pendingChoice,
          pendingPatch: Object.freeze({ ...patch }),
          status: !latestWritable ? 'readonly' : 'error',
          errorCode: errCode,
          errorMessage: errMsg,
        });
        return {
          ok: false,
          code: errCode,
          pendingChoice,
          pendingPatch: { ...patch },
          revision: this.state.revision,
          error: errMsg,
        };
      }

      const afterSnap = this._readSnapshot();
      const afterVal = afterSnap?.value ?? {};
      const acceptedRev = afterSnap?.revision ?? expectedRevision;
      for (const [k, v] of entries) {
        if (afterVal[k] !== v) {
          const errorMessage = `Host accepted '${k}=${String(afterVal[k])}' instead of '${String(v)}'.`;
          this._setState({
            ...this.state,
            saving: false,
            pendingChoice,
            pendingPatch: Object.freeze({ ...patch }),
            status: 'error',
            errorCode: 'HOST_READBACK_MISMATCH',
            errorMessage,
          });
          return { ok: false, code: 'HOST_READBACK_MISMATCH', error: errorMessage };
        }
      }

      const extracted = this._extractFromValue(afterVal);
      this._setState({
        ...this.state,
        ...extracted,
        revision: acceptedRev,
        saving: false,
        pendingChoice: null,
        pendingPatch: null,
        status: 'saved',
        errorCode: null,
        errorMessage: null,
        writeCount: this.state.writeCount + 1,
      });
      return { ok: true, noop: false, ...patch, revision: acceptedRev };
    } catch (err) {
      if (this._disposed || seq !== this._writeSeq) {
        return { ok: false, superseded: true, code: 'SUPERSEDED', ...patch };
      }
      const code = err?.code || 'WRITE_FAILED';
      if (code === 'REVISION_CONFLICT') {
        const latest = this._readSnapshot();
        const latestExtracted = this._extractFromValue(latest?.value ?? {});
        const latestWritable = latest?.writable !== false && latest?.ambiguous !== true;
        this._setState({
          ...this.state,
          ...latestExtracted,
          writable: latestWritable,
          revision: latest?.revision ?? this.state.revision,
          saving: false,
          pendingChoice,
          pendingPatch: Object.freeze({ ...patch }),
          status: 'conflict',
          errorCode: 'REVISION_CONFLICT',
          errorMessage: this._t('conflictNotice'),
        });
        return {
          ok: false,
          code: 'REVISION_CONFLICT',
          pendingChoice,
          pendingPatch: { ...patch },
          revision: this.state.revision,
          error: this.state.errorMessage,
        };
      }

      const errorMessage = err instanceof Error ? err.message : String(err);
      this._setState({
        ...this.state,
        saving: false,
        pendingChoice: null,
        pendingPatch: null,
        status: code === 'READ_ONLY' ? 'readonly' : 'error',
        errorCode: code,
        errorMessage,
      });
      return { ok: false, code, error: errorMessage };
    }
  }

  async selectMode(nextMode) {
    return this.updateSettings({ workMode: nextMode });
  }

  /**
   * Click one of the 4 preference buttons (`economy` | `balanced` | `time` | `quality`).
   * Computes the absolute desired target state from current (or pending) preference and
   * submits that absolute value so conflict retries never double-toggle.
   */
  async clickPreferenceButton(action) {
    if (!PREFERENCE_BUTTON_ACTIONS.includes(action)) {
      const errorMessage = this._t('invalidNotice');
      this._setState({
        ...this.state,
        status: 'error',
        errorCode: 'INVALID_RESOURCE_PREFERENCE',
        errorMessage,
      });
      return { ok: false, code: 'INVALID_RESOURCE_PREFERENCE', error: errorMessage };
    }
    const basePref = this.state.pendingPatch?.resourcePreference ?? this.state.resourcePreference ?? 'balanced';
    const targetPref = nextResourcePreference(basePref, action);
    return this.updateSettings({ resourcePreference: targetPref });
  }

  async selectPreference(nextPref) {
    return this.updateSettings({ resourcePreference: nextPref });
  }

  async restoreOrientation() {
    const patch = this.state.injectL0Overview === false
      ? { orientation: 'on', injectL0Overview: true }
      : { orientation: 'on' };
    return this.updateSettings(patch);
  }

  async retryPending() {
    if (this.state.pendingPatch) {
      return this.updateSettings({ ...this.state.pendingPatch });
    }
    if (this.state.pendingChoice) {
      return this.selectMode(this.state.pendingChoice);
    }
    return { ok: true, noop: true };
  }

  inject() {
    return {
      hooks: { gihWorkMode: this },
      options: WORK_MODE_OPTIONS,
      preferenceButtons: RESOURCE_PREFERENCE_BUTTONS,
      selectMode: (mode) => this.selectMode(mode),
      clickPreferenceButton: (action) => this.clickPreferenceButton(action),
      selectPreference: (pref) => this.selectPreference(pref),
      updateSettings: (patch) => this.updateSettings(patch),
      restoreOrientation: () => this.restoreOrientation(),
      retryPending: () => this.retryPending(),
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

const PREF_TITLE_KEYS = Object.freeze({
  economy: 'prefEconomyTitle',
  balanced: 'prefBalancedTitle',
  time: 'prefTimeTitle',
  quality: 'prefQualityTitle',
  time_quality: 'prefTimeQualityTitle',
});

const WORK_MODE_CARD_STYLES = `
.gih-wm-panel {
  --gih-accent: var(--color-primary, var(--primary, #2563eb));
  --gih-accent-soft: color-mix(in srgb, var(--gih-accent) 10%, transparent);
  --gih-border: color-mix(in srgb, currentColor 16%, transparent);
  --gih-border-strong: color-mix(in srgb, currentColor 28%, transparent);
  --gih-surface: color-mix(in srgb, currentColor 3.5%, transparent);
  --gih-surface-hover: color-mix(in srgb, currentColor 6.5%, transparent);
  --gih-muted: color-mix(in srgb, currentColor 66%, transparent);
  --gih-radius-lg: 10px;
  --gih-radius-md: 8px;
  --gih-radius-sm: 6px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 760px;
  padding: 16px 18px;
  border: 1px solid var(--gih-border);
  border-radius: var(--gih-radius-lg);
  background: var(--gih-surface);
  box-sizing: border-box;
  font-size: 13px;
  line-height: 1.5;
}
.gih-wm-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--gih-border);
}
.gih-wm-header-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 260px;
}
.gih-wm-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
}
.gih-wm-subtitle {
  margin: 0;
  font-size: 12px;
  color: var(--gih-muted);
}
.gih-wm-summary-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--gih-accent) 32%, transparent);
  background: var(--gih-accent-soft);
  color: var(--gih-accent);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.gih-wm-section {
  margin: 0;
  padding: 0;
  border: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gih-wm-section[disabled] {
  opacity: 0.65;
}
.gih-wm-legend {
  padding: 0;
  margin: 0 0 2px;
  font-size: 13px;
  font-weight: 600;
}
.gih-wm-section-desc {
  margin: 0;
  font-size: 12px;
  color: var(--gih-muted);
}
.gih-wm-mode-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
  gap: 10px;
}
.gih-wm-mode-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 13px;
  border: 1.5px solid var(--gih-border);
  border-radius: var(--gih-radius-md);
  background: transparent;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
  box-sizing: border-box;
}
.gih-wm-mode-card:hover {
  border-color: var(--gih-border-strong);
  background: var(--gih-surface-hover);
}
.gih-wm-mode-card:focus-within {
  outline: 2px solid var(--gih-accent);
  outline-offset: 1px;
}
.gih-wm-mode-card[data-selected="true"] {
  border-color: var(--gih-accent);
  background: var(--gih-accent-soft);
}
.gih-wm-mode-card[data-pending="true"] {
  border-style: dashed;
  border-color: var(--gih-accent);
}
.gih-wm-mode-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.gih-wm-mode-radio {
  margin: 0;
  accent-color: var(--gih-accent);
  flex: 0 0 auto;
}
.gih-wm-mode-name {
  font-size: 13.5px;
  font-weight: 600;
}
.gih-wm-badge {
  margin-left: auto;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: color-mix(in srgb, var(--gih-accent) 16%, transparent);
  color: var(--gih-accent);
  white-space: nowrap;
}
.gih-wm-mode-desc {
  display: block;
  padding-left: 22px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--gih-muted);
}
.gih-wm-pref-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 520px) {
  .gih-wm-pref-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.gih-wm-pref-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 12px;
  border: 1.5px solid var(--gih-border);
  border-radius: var(--gih-radius-md);
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.gih-wm-pref-btn:hover:not(:disabled) {
  border-color: var(--gih-border-strong);
  background: var(--gih-surface-hover);
}
.gih-wm-pref-btn:focus-visible {
  outline: 2px solid var(--gih-accent);
  outline-offset: 1px;
}
.gih-wm-pref-btn[aria-pressed="true"] {
  border-color: var(--gih-accent);
  background: var(--gih-accent-soft);
  color: var(--gih-accent);
  font-weight: 600;
}
.gih-wm-pref-btn:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}
.gih-wm-pref-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.28;
  flex: 0 0 auto;
}
.gih-wm-pref-btn[aria-pressed="true"] .gih-wm-pref-dot {
  opacity: 1;
}
.gih-wm-pref-hint {
  margin: 0;
  padding: 8px 11px;
  border-left: 3px solid var(--gih-accent);
  border-radius: 0 var(--gih-radius-sm) var(--gih-radius-sm) 0;
  background: var(--gih-surface-hover);
  font-size: 12px;
  color: var(--gih-muted);
}
.gih-wm-advanced {
  border: 1px solid var(--gih-border);
  border-radius: var(--gih-radius-md);
  background: transparent;
  overflow: hidden;
}
.gih-wm-advanced-summary {
  padding: 9px 12px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.gih-wm-advanced-summary::-webkit-details-marker {
  display: none;
}
.gih-wm-advanced-summary::after {
  content: '▾';
  font-size: 12px;
  color: var(--gih-muted);
  transition: transform 140ms ease;
}
.gih-wm-advanced[open] .gih-wm-advanced-summary {
  border-bottom: 1px solid var(--gih-border);
}
.gih-wm-advanced[open] .gih-wm-advanced-summary::after {
  transform: rotate(180deg);
}
.gih-wm-advanced-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px 14px;
  padding: 12px;
}
.gih-wm-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
}
.gih-wm-control {
  height: 34px;
  padding: 4px 10px;
  border: 1px solid var(--gih-border-strong);
  border-radius: var(--gih-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  box-sizing: border-box;
}
.gih-wm-control:focus-visible {
  outline: 2px solid var(--gih-accent);
  outline-offset: 1px;
}
.gih-wm-notices {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gih-wm-notice {
  margin: 0;
  padding: 9px 12px;
  border-radius: var(--gih-radius-sm);
  border: 1px solid var(--gih-border);
  background: var(--gih-surface-hover);
  font-size: 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.gih-wm-notice--alert {
  border-color: color-mix(in srgb, #dc2626 42%, transparent);
  background: color-mix(in srgb, #dc2626 8%, transparent);
}
.gih-wm-notice--saved {
  border-color: color-mix(in srgb, #16a34a 38%, transparent);
  background: color-mix(in srgb, #16a34a 8%, transparent);
}
.gih-wm-notice-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.gih-wm-action-btn {
  padding: 4px 10px;
  border: 1px solid var(--gih-border-strong);
  border-radius: var(--gih-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.gih-wm-action-btn:hover:not(:disabled) {
  background: var(--gih-surface-hover);
}
.gih-wm-footnote {
  margin: 0;
  font-size: 11.5px;
  color: var(--gih-muted);
}
`;

/**
 * Real React component rendered by DSH's `plugins.bundle.config` slot (`summary` and `page` views).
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

  const resolveAction = (key, fallback = () => {}) =>
    typeof props[key] === 'function'
      ? props[key]
      : typeof props.controller?.[key] === 'function'
        ? (...a) => props.controller[key](...a)
        : fallback;

  const onSelectMode = resolveAction('selectMode');
  const onClickPref = resolveAction('clickPreferenceButton');
  const onUpdate = resolveAction('updateSettings');
  const onRestoreOrientation = resolveAction('restoreOrientation');
  const onRetry = resolveAction('retryPending', () => (state.pendingChoice ? onSelectMode(state.pendingChoice) : null));
  const onDiscard = resolveAction('discard', null);

  const activePref = asAcceptedPreference(state.resourcePreference);
  const activeOpt = WORK_MODE_OPTIONS.find((o) => o.value === state.selected);
  const modeLabel = activeOpt ? t(activeOpt.titleKey) : state.legacyDualNotice ? 'dual' : t('summaryDesc');
  const prefLabel = t(PREF_TITLE_KEYS[activePref] ?? 'prefBalancedTitle');

  if (props.view === 'summary') {
    return R.createElement(
      'span',
      {
        'data-gih-view': 'summary',
        'data-gih-mode': state.selected ?? '',
        'data-gih-preference': activePref,
      },
      activeOpt ? `${t('summaryDesc')} (${modeLabel} · ${prefLabel})` : t('summaryDesc')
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
        className: 'gih-wm-mode-card',
        'data-gih-option': opt.value,
        'data-selected': checked ? 'true' : 'false',
        'data-pending': isPending ? 'true' : 'false',
      },
      R.createElement(
        'span',
        { className: 'gih-wm-mode-top' },
        R.createElement('input', {
          id: inputId,
          type: 'radio',
          name: groupName,
          value: opt.value,
          checked,
          disabled: isDisabled,
          className: 'gih-wm-mode-radio',
          onChange: () => {
            onSelectMode(opt.value);
          },
        }),
        R.createElement('strong', { className: 'gih-wm-mode-name' }, t(opt.titleKey)),
        opt.recommended
          ? R.createElement('span', { className: 'gih-wm-badge', 'data-gih-badge': 'recommended' }, t('recommendedBadge'))
          : null
      ),
      R.createElement('span', { className: 'gih-wm-mode-desc', 'data-gih-desc': opt.value }, t(opt.descKey))
    );
  });

  const prefButtonNodes = RESOURCE_PREFERENCE_BUTTONS.map((btn) => {
    const pressed = isPreferenceButtonPressed(activePref, btn.action);
    return R.createElement(
      'button',
      {
        key: btn.action,
        type: 'button',
        className: 'gih-wm-pref-btn',
        'data-gih-pref': btn.action,
        'aria-pressed': pressed ? 'true' : 'false',
        disabled: isDisabled,
        onClick: () => {
          onClickPref(btn.action);
        },
      },
      R.createElement('span', { className: 'gih-wm-pref-dot', 'aria-hidden': 'true' }),
      t(btn.titleKey)
    );
  });

  const notices = [];
  if (state.legacyDualNotice) {
    notices.push(
      R.createElement('p', { key: 'dual', role: 'status', className: 'gih-wm-notice', 'data-gih-notice': 'legacy-dual' }, t('legacyDualNotice'))
    );
  }
  if (state.invalidPreferenceNotice) {
    notices.push(
      R.createElement('p', { key: 'invalid-pref', role: 'status', className: 'gih-wm-notice', 'data-gih-notice': 'invalid-preference' }, t('invalidPrefNotice'))
    );
  }
  if (state.injectL0Overview === false) {
    notices.push(
      R.createElement(
        'div',
        { key: 'inject-l0-disabled', role: 'status', className: 'gih-wm-notice', 'data-gih-notice': 'inject-l0-disabled' },
        R.createElement('span', null, t('injectL0DisabledNotice')),
        R.createElement(
          'button',
          {
            type: 'button',
            className: 'gih-wm-action-btn',
            'data-gih-action': 'restore-orientation-l0',
            disabled: isDisabled,
            onClick: () => onRestoreOrientation(),
          },
          t('recoverOrientationLabel')
        )
      )
    );
  }
  if (state.legacyEnableProactiveHintsNotice) {
    notices.push(
      R.createElement(
        'div',
        { key: 'legacy-proactive', role: 'status', className: 'gih-wm-notice', 'data-gih-notice': 'legacy-proactive' },
        R.createElement('span', null, t('legacyProactiveNotice')),
        R.createElement(
          'button',
          {
            type: 'button',
            className: 'gih-wm-action-btn',
            'data-gih-action': 'restore-orientation',
            disabled: isDisabled,
            onClick: () => onRestoreOrientation(),
          },
          t('recoverOrientationLabel')
        )
      )
    );
  }
  if (state.status === 'saving') {
    notices.push(
      R.createElement('p', { key: 'saving', role: 'status', className: 'gih-wm-notice', 'data-gih-status': 'saving' }, t('savingLabel'))
    );
  } else if (state.status === 'saved') {
    notices.push(
      R.createElement(
        'p',
        { key: 'saved', role: 'status', className: 'gih-wm-notice gih-wm-notice--saved', 'data-gih-status': 'saved' },
        t('savedLabel')
      )
    );
  } else if (state.status === 'readonly' || state.status === 'unavailable' || state.status === 'loading') {
    notices.push(
      R.createElement(
        'p',
        { key: 'state', role: 'status', className: 'gih-wm-notice', 'data-gih-status': state.status },
        state.errorMessage ?? t(state.status === 'unavailable' ? 'unavailableNotice' : state.status === 'loading' ? 'loadingNotice' : 'readOnlyNotice')
      )
    );
  } else if (state.status === 'conflict') {
    notices.push(
      R.createElement(
        'div',
        { key: 'conflict', role: 'alert', className: 'gih-wm-notice gih-wm-notice--alert', 'data-gih-status': 'conflict' },
        R.createElement('span', null, state.errorMessage ?? t('conflictNotice')),
        R.createElement(
          'span',
          { className: 'gih-wm-notice-actions' },
          state.pendingPatch || state.pendingChoice
            ? R.createElement(
                'button',
                {
                  type: 'button',
                  className: 'gih-wm-action-btn',
                  'data-gih-action': 'retry',
                  onClick: () => {
                    onRetry();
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
                  className: 'gih-wm-action-btn',
                  'data-gih-action': 'discard',
                  onClick: () => {
                    onDiscard();
                  },
                },
                t('discardLabel')
              )
            : null
        )
      )
    );
  } else if (state.status === 'error') {
    notices.push(
      R.createElement(
        'p',
        { key: 'error', role: 'alert', className: 'gih-wm-notice gih-wm-notice--alert', 'data-gih-status': 'error' },
        state.errorMessage ?? t('rejectedNotice')
      )
    );
  }

  const advancedSection = R.createElement(
    'details',
    { className: 'gih-wm-advanced', 'data-gih-section': 'advanced' },
    R.createElement('summary', { className: 'gih-wm-advanced-summary' }, t('advancedToggle')),
    R.createElement(
      'div',
      { className: 'gih-wm-advanced-grid', 'data-gih-advanced-body': 'true' },
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('orientationLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'orientation',
            value: state.orientation ?? 'on',
            disabled: isDisabled,
            onChange: (e) => {
              const nextVal = e?.target?.value ?? 'on';
              if (nextVal === 'on' && state.injectL0Overview === false) {
                onRestoreOrientation();
              } else {
                onUpdate({ orientation: nextVal });
              }
            },
          },
          ORIENTATION_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'auto' ? 'optAuto' : v === 'on' ? 'optOn' : 'optOff'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('externalLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'externalSuggestions',
            value: state.externalSuggestions ?? 'onDemand',
            disabled: isDisabled,
            onChange: (e) => onUpdate({ externalSuggestions: e?.target?.value ?? 'onDemand' }),
          },
          EXTERNAL_SUGGESTIONS_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'onDemand' ? 'optOnDemand' : 'optOff'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('advisorLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'advisorSuggestions',
            value: state.advisorSuggestions ?? 'onDemand',
            disabled: isDisabled,
            onChange: (e) => onUpdate({ advisorSuggestions: e?.target?.value ?? 'onDemand' }),
          },
          ADVISOR_SUGGESTIONS_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'onDemand' ? 'optOnDemand' : 'optOff'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('diagnosticsLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'diagnostics',
            value: state.diagnostics ?? 'summary',
            disabled: isDisabled,
            onChange: (e) => onUpdate({ diagnostics: e?.target?.value ?? 'summary' }),
          },
          DIAGNOSTICS_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'summary' ? 'optSummary' : 'optOff'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('runtimeIntegrationLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'runtimeIntegration',
            value: state.runtimeIntegration ?? 'observe',
            disabled: isDisabled,
            onChange: (e) => onUpdate({ runtimeIntegration: e?.target?.value ?? 'observe' }),
          },
          RUNTIME_INTEGRATION_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'protect' ? 'optProtect' : v === 'observe' ? 'optObserve' : 'optOff'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('runtimeHintsLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'runtimeHints',
            value: state.runtimeHints ?? 'auto',
            disabled: isDisabled,
            onChange: (e) => onUpdate({ runtimeHints: e?.target?.value ?? 'auto' }),
          },
          RUNTIME_HINTS_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'auto' ? 'optAuto' : 'optOff'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('projectMemoryLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'projectMemory',
            value: state.projectMemory ?? 'off',
            disabled: isDisabled,
            onChange: (e) => onUpdate({ projectMemory: e?.target?.value ?? 'off' }),
          },
          PROJECT_MEMORY_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'project' ? 'optProject' : 'optOff'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('localTraceLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'localTrace',
            value: state.localTrace ?? 'session',
            disabled: isDisabled,
            onChange: (e) => onUpdate({ localTrace: e?.target?.value ?? 'session' }),
          },
          LOCAL_TRACE_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'session' ? 'optSession' : 'optOff'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('toolNamingLabel'),
        R.createElement(
          'select',
          {
            className: 'gih-wm-control',
            'data-gih-setting': 'toolNaming',
            value: state.toolNaming ?? 'auto',
            disabled: isDisabled,
            onChange: (e) => onUpdate({ toolNaming: e?.target?.value ?? 'auto' }),
          },
          TOOL_NAMING_VALUES.map((v) =>
            R.createElement('option', { key: v, value: v }, t(v === 'prefixed' ? 'optPrefixed' : 'optAuto'))
          )
        )
      ),
      R.createElement(
        'label',
        { className: 'gih-wm-field' },
        t('concurrentLabel'),
        R.createElement('input', {
          type: 'number',
          className: 'gih-wm-control',
          'data-gih-setting': 'maxManagedConcurrent',
          min: MAX_MANAGED_CONCURRENT_LIMITS.min,
          max: MAX_MANAGED_CONCURRENT_LIMITS.max,
          step: 1,
          value: state.maxManagedConcurrent ?? MAX_MANAGED_CONCURRENT_LIMITS.default,
          disabled: isDisabled,
          onChange: (e) => {
            const raw = e?.target?.value;
            const n = Number(raw);
            onUpdate({ maxManagedConcurrent: n });
          },
        })
      )
    )
  );

  return R.createElement(
    'section',
    {
      className: 'gih-wm-panel',
      'data-gih-view': 'page',
      'data-gih-entry': state.entryId ?? GIH_SETTINGS_ENTRY_ID,
      'data-gih-preference': activePref,
      'aria-labelledby': `${headingId}-title`,
    },
    R.createElement('style', { 'data-gih-style': 'work-mode' }, WORK_MODE_CARD_STYLES),
    R.createElement(
      'header',
      { className: 'gih-wm-header' },
      R.createElement(
        'div',
        { className: 'gih-wm-header-main' },
        R.createElement('h3', { id: `${headingId}-title`, className: 'gih-wm-title' }, t('title')),
        R.createElement('p', { id: `${headingId}-note`, className: 'gih-wm-subtitle' }, t('effectNote'))
      ),
      R.createElement('span', { className: 'gih-wm-summary-pill', 'data-gih-current-pill': 'true' }, `${modeLabel} · ${prefLabel}`)
    ),
    R.createElement(
      'fieldset',
      {
        role: 'radiogroup',
        className: 'gih-wm-section',
        'aria-labelledby': `${headingId}-title`,
        'aria-describedby': `${headingId}-note`,
        disabled: isDisabled,
      },
      R.createElement('legend', { className: 'gih-wm-legend' }, t('title')),
      R.createElement('p', { className: 'gih-wm-section-desc' }, t('modeSectionHint')),
      R.createElement('div', { className: 'gih-wm-mode-grid' }, ...optionNodes)
    ),
    R.createElement(
      'fieldset',
      {
        role: 'group',
        className: 'gih-wm-section',
        'data-gih-group': 'resource-preference',
        'aria-label': t('preferenceTitle'),
        disabled: isDisabled,
      },
      R.createElement('legend', { className: 'gih-wm-legend' }, t('preferenceTitle')),
      R.createElement('p', { className: 'gih-wm-section-desc', 'data-gih-pref-desc': 'true' }, t('preferenceDesc')),
      R.createElement('div', { className: 'gih-wm-pref-grid' }, ...prefButtonNodes),
      R.createElement('p', { className: 'gih-wm-pref-hint', 'data-gih-pref-hint': activePref }, t(PREF_HINT_KEYS[activePref]))
    ),
    notices.length > 0 ? R.createElement('div', { className: 'gih-wm-notices' }, ...notices) : null,
    advancedSection,
    R.createElement('p', { className: 'gih-wm-footnote', 'data-gih-skill-reload-hint': 'true' }, t('skillReloadHint')),
    R.createElement('p', { className: 'gih-wm-footnote', 'data-gih-active-state': 'unknown' }, t('activeStateUnknown'))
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
 * Mount the GIH settings card into DSH's keyed `plugins.bundle.config` slot.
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

    const registerCard = () =>
      slotsSvc.register(
        {
          name: 'plugins.bundle.config',
          key: '@gih-dsh/bundle',
          locale: NS,
          inject: () => face,
        },
        GihWorkModeCard
      );

    const mountPage = () =>
      configFormsSvc.whileServed([GIH_SETTINGS_ENTRY_ID], () =>
        typeof slotsSvc.inject === 'function'
          ? slotsSvc.inject('plugins.bundle.config', registerCard)
          : registerCard()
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

export { getPreferenceObjectives, nextResourcePreference };

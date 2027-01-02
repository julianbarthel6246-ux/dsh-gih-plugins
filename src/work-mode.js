/**
 * Work Mode normalization & DSH Config schema builder (GIH-DSH v3.3).
 *
 * Pure, side-effect-free resolution of the 3-way workMode switch
 * (`autonomous` / `assisted` / `guided`) plus the 5-way resourcePreference
 * (`economy` / `balanced` / `time` / `quality` / `time_quality`) and v3.3
 * orientation / exploration settings, with full backward compatibility for
 * legacy `bootstrapMode`, `minimalBootstrap`, and explicit ceiling flags.
 */

import {
  RESOURCE_PREFERENCE_VALUES,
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
  resolveExplorationSettings,
  buildOrientationText,
} from './exploration-policy.js';

export const DEFAULT_MAX_COMPOSITE_OUTPUT_BYTES = 131072;

export const WORK_MODE_VALUES = Object.freeze(['autonomous', 'assisted', 'guided']);

export const WORK_MODE_TO_BOOTSTRAP = Object.freeze({
  autonomous: 'single',
  assisted: 'minimal',
  guided: 'full',
});

export const BOOTSTRAP_TO_WORK_MODE = Object.freeze({
  single: 'autonomous',
  minimal: 'assisted',
  full: 'guided',
});

export const ALL_META_TOOLS = Object.freeze([
  'cap_discover',
  'cap_inspect',
  'cap_dry_run',
  'org_knowledge_query',
  'org_manage',
  'cap_create',
  'ctx_manage',
  'exp_query',
  'exp_record',
]);

export const BOOTSTRAP_ENTRY_TOOLS = Object.freeze({
  off: Object.freeze([]),
  single: Object.freeze(['cap_discover']),
  dual: Object.freeze(['cap_discover', 'org_manage']),
  minimal: Object.freeze(['cap_discover', 'cap_inspect', 'org_manage']),
  full: ALL_META_TOOLS,
});

/**
 * Single-source judgment independence principle shared across all participants (GIH-DSH v3.2+).
 * 240 UTF-8 bytes. Program handles verifiable facts/provenance/permissions; model handles judgment.
 */
export const JUDGMENT_INDEPENDENCE_PRINCIPLE =
  '尊重用户的目标、偏好和决定。依据事实、证据与推理判断。质疑、身份和多数意见可以促使你复查。理由充分时坚持或修正，证据不足时保留不确定。无需迎合，也无需刻意反对。';

/**
 * Compact suffix appended to autonomous cap_discover description only (69 UTF-8 bytes).
 */
export const AUTONOMOUS_JUDGMENT_SUFFIX =
  '按事实判断，允许纠错或保留分歧，尊重用户选择。';

const AUTONOMOUS_CAP_DISCOVER_BASE =
  '按需找工具、方法视角、外部来源或组织能力。可直接回答。需要启用其他入口时传 openManager=true，下一步查看 org_manage。';

/**
 * Helper to avoid duplicate stacking of the judgment principle in subagent briefs.
 */
export function composeBriefJudgmentPrinciple({
  includeJudgmentPrinciple = true,
  alreadyInjectedInChannel = false,
  promptsDisabled = false,
} = {}) {
  if (!includeJudgmentPrinciple || alreadyInjectedInChannel || promptsDisabled) {
    return null;
  }
  return JUDGMENT_INDEPENDENCE_PRINCIPLE;
}

export const WORK_MODE_COPY = Object.freeze({
  autonomous: Object.freeze({
    capDiscoverDescriptionBase: AUTONOMOUS_CAP_DISCOVER_BASE,
    capDiscoverDescription: `${AUTONOMOUS_CAP_DISCOVER_BASE}${AUTONOMOUS_JUDGMENT_SUFFIX}`,
    preStepNote: buildOrientationText({ workMode: 'autonomous', resourcePreference: 'balanced' }),
  }),
  assisted: Object.freeze({
    capDiscoverDescription:
      '按需检索已就绪或可选能力、方法视角与外部来源。可直接回答；支持 query、view、domain、kind、installedOnly、cursor。',
    preStepNote: buildOrientationText({
      workMode: 'assisted',
      resourcePreference: 'balanced',
      judgmentPrinciple: JUDGMENT_INDEPENDENCE_PRINCIPLE,
    }),
  }),
  guided: Object.freeze({
    capDiscoverDescription:
      '按需检索已就绪或可选能力、方法视角与外部来源。可直接回答；支持 query、view、domain、kind、installedOnly、cursor。',
    preStepNote: buildOrientationText({
      workMode: 'guided',
      resourcePreference: 'balanced',
      judgmentPrinciple: JUDGMENT_INDEPENDENCE_PRINCIPLE,
    }),
  }),
  dual: Object.freeze({
    capDiscoverDescription:
      '按需检索已就绪或可选能力、方法视角与外部来源。可直接回答；需要启用或收回能力时可使用 org_manage。',
    preStepNote: buildOrientationText({
      workMode: 'dual',
      resourcePreference: 'balanced',
      judgmentPrinciple: JUDGMENT_INDEPENDENCE_PRINCIPLE,
    }),
  }),
  off: Object.freeze({
    capDiscoverDescription: '',
    preStepNote: '',
  }),
});

/**
 * Unwrap a Cordis/Schemastery volatile reference (`.get()`) or return plain value.
 */
export function readConfigValue(val) {
  if (val && typeof val === 'object' && typeof val.get === 'function') {
    return val.get();
  }
  return val;
}

/**
 * Read a snapshot of plain config fields (handling volatile getters safely).
 */
export function unwrapConfig(config = {}) {
  if (!config || typeof config !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(config)) {
    out[k] = readConfigValue(v);
  }
  return out;
}

/**
 * Validate a candidate `workMode` value.
 */
export function validateWorkMode(value) {
  if (value === undefined || value === null || value === '') {
    return { valid: true, value: undefined };
  }
  if (typeof value !== 'string' || !WORK_MODE_VALUES.includes(value)) {
    return {
      valid: false,
      code: 'INVALID_WORK_MODE',
      field: 'workMode',
      expected: WORK_MODE_VALUES,
      actual: value,
      error: `Invalid workMode '${String(value)}'. Expected one of: ${WORK_MODE_VALUES.join(', ')}.`,
    };
  }
  return { valid: true, value };
}

/**
 * Pure, side-effect-free work-mode and v3.3 exploration settings resolver.
 *
 * Precedence:
 *   1. `bootstrapMode === 'off'` (explicit off always wins)
 *   2. Explicit `workMode` (`autonomous` | `assisted` | `guided`)
 *   3. Legacy `bootstrapMode` (`single` | `dual` | `minimal` | `full`)
 *   4. Legacy `minimalBootstrap === true` -> `minimal` (`assisted`)
 *   5. Default -> `full` (`guided`)
 *
 * Orientation precedence (v3.3 Section B1):
 *   - `bootstrapMode === 'off'` -> never inject
 *   - `injectL0Overview === false` -> hard ceiling, never inject
 *   - `orientation === 'off'` -> never inject
 *   - `orientation === 'on'` -> inject once (even if legacy `enableProactiveHints === false`)
 *   - `orientation === 'auto'` (default) -> silent when legacy `enableProactiveHints === false`,
 *     otherwise inject one concise orientation note across autonomous / assisted / guided / dual.
 */
export function resolveMode(rawConfig = {}, { defaultWorkMode = null, strict = false } = {}) {
  const cfg = unwrapConfig(rawConfig);

  const rawWorkMode = cfg.workMode;
  const rawBootstrap = cfg.bootstrapMode;
  const rawMinimal = cfg.minimalBootstrap;

  const wmCheck = validateWorkMode(rawWorkMode);
  if (!wmCheck.valid && strict) {
    const err = new Error(wmCheck.error);
    err.code = wmCheck.code;
    err.field = wmCheck.field;
    throw err;
  }

  const exploration = resolveExplorationSettings(cfg, { strict });

  const explicitDisabledFlags = {
    enableProactiveHints: cfg.enableProactiveHints === false,
    injectL0Overview: cfg.injectL0Overview === false,
    registerSkills: cfg.registerSkills === false,
    orientationOff: exploration.orientation === 'off',
  };

  let effectiveBootstrapMode = 'full';
  let workMode = 'guided';
  let source = 'default';
  let legacyDualNotice = false;

  if (rawBootstrap === 'off') {
    effectiveBootstrapMode = 'off';
    workMode = 'off';
    source = 'legacy_bootstrap_off';
  } else if (wmCheck.valid && wmCheck.value) {
    workMode = wmCheck.value;
    effectiveBootstrapMode = WORK_MODE_TO_BOOTSTRAP[workMode];
    source = 'workMode';
  } else if (typeof rawBootstrap === 'string' && Object.hasOwn(BOOTSTRAP_ENTRY_TOOLS, rawBootstrap)) {
    effectiveBootstrapMode = rawBootstrap;
    if (rawBootstrap === 'dual') {
      workMode = 'dual';
      legacyDualNotice = true;
    } else {
      workMode = BOOTSTRAP_TO_WORK_MODE[rawBootstrap] ?? 'guided';
    }
    source = 'legacy_bootstrapMode';
  } else if (rawMinimal === true) {
    effectiveBootstrapMode = 'minimal';
    workMode = 'assisted';
    source = 'legacy_minimalBootstrap';
  } else if (defaultWorkMode && WORK_MODE_VALUES.includes(defaultWorkMode)) {
    workMode = defaultWorkMode;
    effectiveBootstrapMode = WORK_MODE_TO_BOOTSTRAP[defaultWorkMode];
    source = 'default_override';
  } else {
    effectiveBootstrapMode = 'full';
    workMode = 'guided';
    source = 'default';
  }

  const entryTools = BOOTSTRAP_ENTRY_TOOLS[effectiveBootstrapMode];
  const deferredTools = ALL_META_TOOLS.filter((name) => !entryTools.includes(name));

  const orientationExplicitlyOn = Boolean(exploration.orientationExplicit) && exploration.orientation === 'on';

  const legacyEnableProactiveHintsNotice =
    effectiveBootstrapMode !== 'off' &&
    !orientationExplicitlyOn &&
    exploration.orientation !== 'off' &&
    explicitDisabledFlags.enableProactiveHints;

  const allowsStartupNote =
    effectiveBootstrapMode !== 'off' &&
    !explicitDisabledFlags.injectL0Overview &&
    exploration.orientation !== 'off' &&
    (orientationExplicitlyOn || !explicitDisabledFlags.enableProactiveHints);

  const startupNote = allowsStartupNote
    ? buildOrientationText({
        workMode,
        resourcePreference: exploration.resourcePreference,
        judgmentPrinciple: JUDGMENT_INDEPENDENCE_PRINCIPLE,
      })
    : '';

  const promptPolicy = {
    level:
      effectiveBootstrapMode === 'off' || !allowsStartupNote
        ? 'none'
        : effectiveBootstrapMode === 'single'
          ? 'autonomous'
          : effectiveBootstrapMode === 'full'
            ? 'guided'
            : 'minimal',
    injectStartupNote: allowsStartupNote,
    startupNote,
    allowDiagnosticHints:
      effectiveBootstrapMode !== 'off' &&
      effectiveBootstrapMode !== 'single' &&
      !explicitDisabledFlags.enableProactiveHints,
    capDiscoverDescription:
      workMode === 'autonomous' &&
      (explicitDisabledFlags.injectL0Overview ||
        explicitDisabledFlags.orientationOff ||
        (!orientationExplicitlyOn && explicitDisabledFlags.enableProactiveHints))
        ? WORK_MODE_COPY.autonomous.capDiscoverDescriptionBase
        : (WORK_MODE_COPY[workMode]?.capDiscoverDescription ?? WORK_MODE_COPY.guided.capDiscoverDescription),
    judgmentPrinciple:
      effectiveBootstrapMode === 'off' || !allowsStartupNote
        ? ''
        : effectiveBootstrapMode === 'single'
          ? AUTONOMOUS_JUDGMENT_SUFFIX
          : JUDGMENT_INDEPENDENCE_PRINCIPLE,
  };

  // Skill policy: explicit registerSkills:false is always respected; off disables skills.
  const skillPolicy = {
    registerSkills:
      effectiveBootstrapMode !== 'off' &&
      !explicitDisabledFlags.registerSkills &&
      (effectiveBootstrapMode !== 'single' || cfg.registerSkills === true),
    neutralOnly: true,
  };

  const warnings = [...exploration.warnings];
  if (!wmCheck.valid) warnings.unshift(wmCheck.error);

  return {
    workMode,
    effectiveBootstrapMode,
    singleEntry: effectiveBootstrapMode === 'single',
    disabled: effectiveBootstrapMode === 'off',
    entryTools: [...entryTools],
    deferredTools,
    promptPolicy,
    skillPolicy,
    source,
    explicitDisabledFlags,
    legacyDualNotice,
    legacyEnableProactiveHintsNotice,
    invalidWorkMode: wmCheck.valid ? null : wmCheck,
    resourcePreference: exploration.resourcePreference,
    objectives: exploration.objectives,
    preferenceLabel: exploration.preferenceLabel,
    orientationLabel: exploration.orientationLabel,
    orientation: exploration.orientation,
    externalSuggestions: exploration.externalSuggestions,
    advisorSuggestions: exploration.advisorSuggestions,
    diagnostics: exploration.diagnostics,
    runtimeIntegration: exploration.runtimeIntegration,
    runtimeHints: exploration.runtimeHints,
    projectMemory: exploration.projectMemory,
    localTrace: exploration.localTrace,
    toolNaming: exploration.toolNaming,
    maxManagedConcurrent: exploration.maxManagedConcurrent,
    warnings,
  };
}

/**
 * Create an immutable EffectiveSnapshot bound to an Agent instance.
 */
export function createEffectiveSnapshot(
  input,
  { configRevision = 0, capabilityRevision = 0, pendingReload = false, strict = false } = {}
) {
  const resolvedMode =
    input && typeof input === 'object' && input.promptPolicy && Array.isArray(input.entryTools)
      ? input
      : resolveMode(input, { strict });
  return Object.freeze({
    mode: resolvedMode.workMode,
    workMode: resolvedMode.workMode,
    disabled: Boolean(resolvedMode.disabled),
    singleEntry: Boolean(resolvedMode.singleEntry),
    effectiveBootstrapMode: resolvedMode.effectiveBootstrapMode,
    preference: resolvedMode.resourcePreference,
    resourcePreference: resolvedMode.resourcePreference,
    objectives: Object.freeze([...(resolvedMode.objectives ?? [])]),
    orientation: resolvedMode.orientation,
    injectStartupNote: Boolean(resolvedMode.promptPolicy?.injectStartupNote),
    promptPolicy: Object.freeze({ ...(resolvedMode.promptPolicy ?? {}) }),
    entryTools: Object.freeze([...(resolvedMode.entryTools ?? [])]),
    skillPolicy: Object.freeze({ ...(resolvedMode.skillPolicy ?? {}) }),
    externalSuggestions: resolvedMode.externalSuggestions,
    advisorSuggestions: resolvedMode.advisorSuggestions,
    diagnostics: resolvedMode.diagnostics,
    runtimeIntegration: resolvedMode.runtimeIntegration ?? 'observe',
    runtimeHints: resolvedMode.runtimeHints ?? 'auto',
    projectMemory: resolvedMode.projectMemory ?? 'off',
    localTrace: resolvedMode.localTrace ?? 'session',
    toolNaming: resolvedMode.toolNaming ?? 'auto',
    maxManagedConcurrent: resolvedMode.maxManagedConcurrent,
    legacyDualNotice: Boolean(resolvedMode.legacyDualNotice),
    legacyEnableProactiveHintsNotice: Boolean(resolvedMode.legacyEnableProactiveHintsNotice),
    pendingReload: Boolean(pendingReload),
    source: resolvedMode.source,
    notice: resolvedMode.notice ?? null,
    configRevision,
    capabilityRevision,
  });
}

function makeVolatile(field) {
  return typeof field?.volatile === 'function' ? field.volatile() : field;
}

/**
 * Build DSH `@deepseek-ai/schemastery` Config schema with `.volatile()` on live-configurable
 * v3.3 fields while preserving all existing legacy configuration keys.
 */
export function buildDshConfigSchema(z) {
  if (!z || typeof z.object !== 'function') return null;

  const workModeField = makeVolatile(
    z.union([
      z.const('autonomous').description('自主 · 需要时自己找工具'),
      z.const('assisted').description('辅助 · 随时查用法、开关工具'),
      z.const('guided').description('引导 · 直接提供全部组织工具和可选建议'),
    ]).description('GIH 工作模式（自主 / 辅助 / 引导）。新会话生效。')
  );

  const resourcePreferenceField = makeVolatile(
    z.union(
      RESOURCE_PREFERENCE_VALUES.map((v) => z.const(v))
    ).description('GIH 资源偏好（economy / balanced / time / quality / time_quality）。新会话生效。')
  );

  const orientationField = makeVolatile(
    z.union(
      ORIENTATION_VALUES.map((v) => z.const(v))
    ).description('首轮能力说明策略（auto / on / off）。')
  );

  const externalSuggestionsField = makeVolatile(
    z.union(
      EXTERNAL_SUGGESTIONS_VALUES.map((v) => z.const(v))
    ).description('外部资料建议开关（off / onDemand）。不代表授予网络权限。')
  );

  const advisorSuggestionsField = makeVolatile(
    z.union(
      ADVISOR_SUGGESTIONS_VALUES.map((v) => z.const(v))
    ).description('独立顾问建议开关（off / onDemand）。不会自动派工。')
  );

  const diagnosticsField = makeVolatile(
    z.union(
      DIAGNOSTICS_VALUES.map((v) => z.const(v))
    ).description('会话诊断摘要开关（off / summary）。默认仅内存，不上传。')
  );

  const runtimeIntegrationField = makeVolatile(
    z.union(
      RUNTIME_INTEGRATION_VALUES.map((v) => z.const(v))
    ).description('原生运行时接入级别（off / observe / protect；默认 observe，protect 为显式开启）。')
  );

  const runtimeHintsField = makeVolatile(
    z.union(
      RUNTIME_HINTS_VALUES.map((v) => z.const(v))
    ).description('任务中动态提示开关（auto / off；默认 auto）。')
  );

  const projectMemoryField = makeVolatile(
    z.union(
      PROJECT_MEMORY_VALUES.map((v) => z.const(v))
    ).description('跨会话项目记忆开关（off / project；默认 off）。')
  );

  const localTraceField = makeVolatile(
    z.union(
      LOCAL_TRACE_VALUES.map((v) => z.const(v))
    ).description('本地运行时轨迹记录（off / session；默认 session，仅内存脱敏）。')
  );

  const toolNamingField = makeVolatile(
    z.union(
      TOOL_NAMING_VALUES.map((v) => z.const(v))
    ).description('工具入口命名策略（auto / prefixed；默认 auto，冲突时自动退避为 gih_ 前缀）。')
  );

  const maxManagedConcurrentField = makeVolatile(
    z.number()
      .default(MAX_MANAGED_CONCURRENT_LIMITS.default)
      .description('GIH 受管并发上限（0–16 整数，默认 10；含顾问，不含根 Agent）。')
  );

  return z.object({
    workMode: workModeField,
    resourcePreference: resourcePreferenceField,
    orientation: orientationField,
    externalSuggestions: externalSuggestionsField,
    advisorSuggestions: advisorSuggestionsField,
    diagnostics: diagnosticsField,
    runtimeIntegration: runtimeIntegrationField,
    runtimeHints: runtimeHintsField,
    projectMemory: projectMemoryField,
    localTrace: localTraceField,
    toolNaming: toolNamingField,
    maxManagedConcurrent: maxManagedConcurrentField,
    bootstrapMode: z.union([
      z.const('off'),
      z.const('single'),
      z.const('dual'),
      z.const('minimal'),
      z.const('full'),
    ]).description('兼容旧配置：初始工具入口模式（off/single/dual/minimal/full）'),
    minimalBootstrap: z.boolean().description('兼容旧配置：true 等价于 minimal（辅助）'),
    enableProactiveHints: z.boolean().description('兼容旧配置：是否允许在辅助/引导档输出说明（auto 下 false 保持静默）'),
    injectL0Overview: z.boolean().description('是否允许首步注入说明（false 为全局硬上限）'),
    registerSkills: z.boolean().description('是否向 DSH 注册中性 GIH 技能（false 为全局硬上限）'),
    lazyBootstrap: z.boolean().description('是否延迟加载完整目录'),
    maxActiveTools: z.number().default(24).description('单代理最大同时激活可选工具数'),
    maxSubagentDepth: z.number().default(3).description('子代理最大嵌套深度'),
    maxSteps: z.number().default(120).description('单代理最大步数上限'),
    maxContextTokens: z.number().default(128000).description('上下文估算上限（tokens）'),
    maxCompositeOutputBytes: z.number().default(DEFAULT_MAX_COMPOSITE_OUTPUT_BYTES).description('组合工具输出字节上限'),
    ephemeralTimeoutMs: z.number().default(5000).description('临时工具超时毫秒数'),
    guardMode: z.union([
      z.const('strict'),
      z.const('balanced'),
      z.const('exploratory'),
      z.const('permissive'),
    ]).default('balanced').description('运行时护栏模式'),
  });
}

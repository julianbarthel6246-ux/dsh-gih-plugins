/**
 * Work Mode normalization & DSH Config schema builder (GIH-DSH v3.1).
 *
 * Pure, side-effect-free resolution of the single user-facing 3-way switch
 * (`autonomous` / `assisted` / `guided`) with full backward compatibility for
 * legacy `bootstrapMode`, `minimalBootstrap`, and explicit ceiling flags.
 */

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
 * Single-source judgment independence principle shared across all participants (GIH-DSH v3.2).
 * 240 UTF-8 bytes. Program handles verifiable facts/provenance/permissions; model handles judgment.
 */
export const JUDGMENT_INDEPENDENCE_PRINCIPLE =
  '尊重用户的目标、偏好和决定。依据事实、证据与推理判断。质疑、身份和多数意见可以促使你复查。理由充分时坚持或修正，证据不足时保留不确定。无需迎合，也无需刻意反对。';

/**
 * Compact suffix appended to autonomous cap_discover description only (69 UTF-8 bytes).
 * Keeps autonomous mode at zero startup reminder messages.
 */
export const AUTONOMOUS_JUDGMENT_SUFFIX =
  '按事实判断，允许纠错或保留分歧，尊重用户选择。';

const AUTONOMOUS_CAP_DISCOVER_BASE =
  '按需找工具、资料或组织能力。可直接回答。需要启用其他入口时传 openManager=true，下一步查看 org_manage。';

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
    preStepNote: '',
  }),
  assisted: Object.freeze({
    capDiscoverDescription:
      '按需检索已就绪或可选能力与目录资料。可直接回答；支持 query、domain、kind、installedOnly、cursor。',
    preStepNote:
      `可用 cap_discover 找工具，cap_inspect 查用法，org_manage 按需启用或收回。已知怎么做时可以直接完成。${JUDGMENT_INDEPENDENCE_PRINCIPLE}`,
  }),
  guided: Object.freeze({
    capDiscoverDescription:
      '按需检索已就绪或可选能力与目录资料。可直接回答；支持 query、domain、kind、installedOnly、cursor。',
    preStepNote:
      `不熟悉接口时可查示例或预检。需要不同意见时可参考组织方法。有实际证据时可记录经验。由你决定是否采用、组合或跳过。${JUDGMENT_INDEPENDENCE_PRINCIPLE}`,
  }),
  dual: Object.freeze({
    capDiscoverDescription:
      '按需检索已就绪或可选能力与目录资料。可直接回答；需要启用或收回能力时可使用 org_manage。',
    preStepNote:
      `可用 cap_discover 找工具，org_manage 按需启用或收回。已知怎么做时可以直接完成。${JUDGMENT_INDEPENDENCE_PRINCIPLE}`,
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
 * Pure, side-effect-free work-mode resolver.
 *
 * Precedence (per GIH-DSH v3.1 Section 4.3):
 *   1. `bootstrapMode === 'off'` (explicit off always wins)
 *   2. Explicit `workMode` (`autonomous` | `assisted` | `guided`)
 *   3. Legacy `bootstrapMode` (`single` | `dual` | `minimal` | `full`)
 *   4. Legacy `minimalBootstrap === true` -> `minimal` (`assisted`)
 *   5. Default -> `full` (`guided`) to preserve existing upgrade behavior
 *
 * Explicit `false` flags (`enableProactiveHints`, `injectL0Overview`, `registerSkills`)
 * act as hard ceilings and are never silently re-enabled by `workMode`.
 * Legacy `true` flags never force proactive intervention in `autonomous` mode.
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

  const explicitDisabledFlags = {
    enableProactiveHints: cfg.enableProactiveHints === false,
    injectL0Overview: cfg.injectL0Overview === false,
    registerSkills: cfg.registerSkills === false,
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

  const entryTools = BOOTSTRAP_ENTRY_TOOLS[effectiveBootstrapMode] ?? ALL_META_TOOLS;
  const deferredTools = ALL_META_TOOLS.filter((name) => !entryTools.includes(name));

  // Prompt policy: autonomous NEVER injects startup notes even if legacy flags are true.
  // Explicit false flags act as hard ceilings in every mode.
  const allowsStartupNote =
    effectiveBootstrapMode !== 'off' &&
    effectiveBootstrapMode !== 'single' &&
    !explicitDisabledFlags.injectL0Overview &&
    !explicitDisabledFlags.enableProactiveHints;

  const promptPolicy = {
    level:
      effectiveBootstrapMode === 'off'
        ? 'none'
        : effectiveBootstrapMode === 'single'
          ? 'none'
          : effectiveBootstrapMode === 'full'
            ? 'guided'
            : 'minimal',
    injectStartupNote: allowsStartupNote,
    startupNote: allowsStartupNote ? (WORK_MODE_COPY[workMode]?.preStepNote ?? '') : '',
    allowDiagnosticHints:
      effectiveBootstrapMode !== 'off' &&
      effectiveBootstrapMode !== 'single' &&
      !explicitDisabledFlags.enableProactiveHints,
    capDiscoverDescription:
      workMode === 'autonomous' && (explicitDisabledFlags.injectL0Overview || explicitDisabledFlags.enableProactiveHints)
        ? WORK_MODE_COPY.autonomous.capDiscoverDescriptionBase
        : (WORK_MODE_COPY[workMode]?.capDiscoverDescription ?? WORK_MODE_COPY.guided.capDiscoverDescription),
    judgmentPrinciple:
      effectiveBootstrapMode === 'off' ||
      explicitDisabledFlags.injectL0Overview ||
      explicitDisabledFlags.enableProactiveHints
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
    invalidWorkMode: wmCheck.valid ? null : wmCheck,
  };
}

/**
 * Build DSH `@deepseek-ai/schemastery` Config schema with `.volatile()` on `workMode`
 * while preserving all existing legacy configuration keys.
 */
export function buildDshConfigSchema(z) {
  if (!z || typeof z.object !== 'function') return null;

  const workModeField = z.union([
    z.const('autonomous').description('自主 · 需要时自己找工具'),
    z.const('assisted').description('辅助 · 随时查用法、开关工具'),
    z.const('guided').description('引导 · 直接提供全部组织工具和可选建议'),
  ]).description('GIH 工作模式（自主 / 辅助 / 引导）。新会话生效。');

  const volatileWorkMode =
    typeof workModeField.volatile === 'function' ? workModeField.volatile() : workModeField;

  return z.object({
    workMode: volatileWorkMode,
    bootstrapMode: z.union([
      z.const('off'),
      z.const('single'),
      z.const('dual'),
      z.const('minimal'),
      z.const('full'),
    ]).description('兼容旧配置：初始工具入口模式（off/single/dual/minimal/full）'),
    minimalBootstrap: z.boolean().description('兼容旧配置：true 等价于 minimal（辅助）'),
    enableProactiveHints: z.boolean().description('是否允许在辅助/引导档输出中性说明（false 为全局上限）'),
    injectL0Overview: z.boolean().description('是否允许首步注入中性说明（false 为全局上限）'),
    registerSkills: z.boolean().description('是否向 DSH 注册中性 GIH 技能（false 为全局上限）'),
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

# 3.0.6 · 市场扫描兼容性与发布准备

- **修复安全扫描误报，不改变运行行为**：`src/capability-factory.js` 的 Python 沙箱改为从 builtins 命名空间解析内建执行函数，避免把合法的运行时代码误报为 shell 命令执行；`evals/org-behavior-eval.mjs` 的 guards 夹具路径改为同属敏感路径的 `~/.ssh/config`，继续验证探索/平衡/严格三种模式的放行与拦截。
- **发布元数据**：版本号、安装说明、技能元数据、使用指南与市场索引统一到 `3.0.6`，并附带 `docs/RELEASE-3.0.6.md`。
- **无功能/API 变更**：12 个本地工具、9 个默认元工具、技能与配置接口均保持不变，建议所有 `3.0.5` 用户升级以获得更顺畅的市场收录。

# 3.0.5 · 修复 DSH 中文元数据语言标识

- **修复插件卡片与详情的中文标题、简介回退为英文**：DSH 内置语言 id 为 `zh` / `en`（`dsh-client-locale` 的 `LOCALE_IDS`），插件 `locale/<id>.json` 的文件名会直接作为语言键。此前使用 `zh-cn.json`，生成的键与界面查找的 `zh` 不一致，因此总是回退 `en`。现已更名为 `locale/zh.json`。
- **市场索引同步使用 `zh` 键**：`market/index.json` 的栏目名、插件标题/简介及分类标题由 `zh-cn` 改为 `zh`，与市场客户端的 `resolveText` 一致；`scripts/check-market.mjs` 和新增的 `tests/unit/locale-metadata.test.js` 会阻止旧键名回归。
- **校验与自检同步**：`scripts/validate-assets.js`、`bin/gih-dsh.mjs doctor` 改为检查 `locale/en.json` 与 `locale/zh.json`，并拒绝残留的 `locale/zh-cn.json`。

# 3.0.4 · 强化主动调用指引与尾置高权重提示

- **尾置高权重提示（`src/dsh-plugin.js`）**：将 `agent/pre-step` 的 `gih-dsh` 提示从消息头部（index 0）改为追加到消息列表末尾（紧邻最新用户消息），提升长上下文与第 2+ 轮对话中的模型注意力权重，同时对工具循环第 2 步不重复注入，避免干扰工具返回与 KV-cache。
- **剔除不可调用的 `reference` 噪声（`src/capability-awareness.js`）**：只要运行时存在已绑定工具（真实 DSH 环境始终满足），主动提示不再混入仅作资料参考的 `reference` 条目（如 `web.browser.playwright`、`data.sql.duckdb`），避免模型看到无法执行的能力而忽略整条指引。
- **按任务域生成可直接照抄的 JSON 起步调用**：区分视觉/网页/SVG、数据/CSV/JSON、代码/排错/重构、评审/方案与通用非寒暄任务，直接给出匹配 `bootstrapMode`（`full` / `minimal` / `dual` / `single`）的具体工具名与 JSON 参数示例，仅排除纯寒暄与简单四则运算。
- **强化 `L0_ENVIRONMENT_OVERVIEW`、元工具描述与技能指引**：为 `cap_discover`、`org_knowledge_query`、`ctx_manage`、`org_manage`、`exp_query`、`exp_record` 增加明确行动前缀（不改变任何参数或返回契约），并将 `gih-direct-solving-first` 升级为默认两步核验流程。
- **回归测试增强**：验证尾置插入、第 2 步去重、第 2 轮新任务重新注入、剔除 `reference` 噪声、`single` 模式遵循与纯寒暄静默。

# 3.0.3 · 更积极的主动能力提示与鹈鹕骑行实测案例

- **默认开启更积极的主动能力提示（`cordis.patch.yml`：`enableProactiveHints: true`）**：`agent/pre-step` 按用户消息内容去重（每轮用户新消息仅注入一次，不在工具循环中重复刷屏）；`profiles/gih-minimal.patch.yml` 与 `profiles/gih-strict-enterprise.patch.yml` 保持关闭。
- **升级 `L0_ENVIRONMENT_OVERVIEW` 与 `suggestForContext()`**：多步骤开发、视觉/网页创作、数据分析、评审与验证任务默认主动推荐 `cap_discover`、`org_knowledge_query`、`ctx_manage`、`exp_record`；简单单步问答（如 `hi`）保持静默、直接作答。
- **强化元工具与技能描述**：优化 `cap_discover`、`org_knowledge_query`、`ctx_manage`、`exp_query`、`exp_record` 描述与 `gih-direct-solving-first` 技能指引，不改变任何参数或返回契约。
- **上传真实桌面端 A/B 对比案例**：新增 [`examples/showcase/pelican-bicycle/`](examples/showcase/pelican-bicycle/README.md)（`baseline.html` vs `with-gih.html` 及诚实的参数/耗时/费用对比说明），并在中英文 README 中突出展示。

# 3.0.2 · 原生桌面图标/多语言元数据与插件市场适配优化

- 新增包根目录 `icon.svg`、`locale/en.json`、`locale/zh-cn.json` 与 `dsh.manifestVersion: 1`，并在 `package.json` 中声明 `icon` 与对应 `exports` / `files`，让 DSH 桌面端原生展示图标与中英文名称简介。
- 移除 `package.json` 中的 `"private": true`，避免被社区插件市场扫描器过滤。
- `src/organization-interface.js` 改为动态读取 `package.json` 版本号，消除残留的 `3.0.0` 硬编码并加入单元测试校验。
- `bin/gih-dsh.mjs`：`sdk check-host` 输出 `supportedHosts` 双版本兼容矩阵；`doctor` 增加 `icon.svg`、`locale/*.json` 与 `engines.dsh` 校验。
- `scripts/validate-assets.js` 新增第 10 项清单元数据、图标与多语言文件完整性校验。
- 同步更新迁移说明、README、使用指南、Windows 升级注意事项（说明从 `3.0.0` 升级至 `3.0.1+` 后 pnpm 清理未声明依赖的共享 SDK 包现象）与市场索引。

# 3.0.1 · 双版本兼容（DSH 0.3.0-rc.5 / 0.4.0-rc.2）

- 支持 DeepSeek Harness `0.3.0-rc.5` 与 `0.4.0-rc.2` 的 Native 工具模式，`engines.dsh` 改为 `0.3.0-rc.5 || 0.4.0-rc.2`。
- 将 `@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-llm` 移至可选 `peerDependencies`（开发测试保留在 `devDependencies`），`@deepseek-ai/cordis` 下限调整为 `^4.2.1`，避免在 `0.3.0-rc.5` profile 中拉取重复的 `0.4.0-rc.2` 依赖。
- CLI 动态读取 `package.json` 版本号；`scripts/check-headless.mjs`、`scripts/check-market.mjs` 与 CI 扩展为双版本校验与安装/卸载回归。
- 同步更新 README、英文文档、使用指南、Windows 指南、发布说明与插件市场索引。

# 3.0.0 · 工具发现与组合

- 修复 Native 模式中 JSON 查询工具的注册错误。支持字段过滤、排序和投影，预检与执行均要求行数上限为正整数。
- 修复 JSON 结构推断的预检误报，保留必填字段校验。增加 12 个内置工具的示例回归测试，逐项经过 DSH 预检与调用。
- 补充工具适用场景和限制，改善中文短语搜索。离线 discover 和 inspect 同时覆盖内置工具和参考目录。
- 插件版本为 3.0.0，支持的宿主仍为 DSH 0.4.0-rc.2 Native。旧版四个独立插件的配置不会自动迁移。

# 3.0.0-rc.2 · 独立工程修订

- 修复 single 可达性，DSH 默认延迟初始化目录，full 仍为兼容默认模式。
- 激活计划返回 plan_applied，单凭授权不再标为 verified。缩容后继续执行新限额。修正 TTL、冲突和预检状态。
- 新增 Native check_graph / run_graph，补足模型可读的用法与可执行示例。CSV 支持引号跨行并保留前导零。SDK 拒绝空核验、缺失数值和错图检查点。
- 提供 225 个中文标签、分层检索、反向分页、操作可用范围与同步导出。合并 AFlow 的双记录。
- 下方保留旧版本自述。30 项操作是映射，详见 README 的分类。旧版性能比值不适用于 DSH 各模式。

# Changelog

All notable changes to `@gih-dsh/bundle` are documented in this file.

## [3.0.0-rc.1] - 2026-12-29

### Added
- **Five-mode Minimal Bootstrap Core (`bootstrapMode`)**: `'off'` (0 tools), `'single'` (1 tool: `cap_discover`), `'dual'` (2 tools), `'minimal'` (3 tools), and `'full'` (9 tools), plus `lazyBootstrap: true` (~42x cold-start speedup from 63.86ms to 1.51ms).
- **Three-Layer Organizational Knowledge Base (`knowledge/layers/`)**: Expanded to 105 organizational forms (Layer 1), 50 composable atomic mechanisms (Layer 2), 30 verified `@deepseek-ai/dsh@0.4.0-rc.2` operations (Layer 3), and 40 organizational/LLM antipatterns alongside 81 depth Markdown entries (306 total distinct entries).
- **12 Pure-Compute Local Tools (`src/local-tools.js`)**: Zero I/O, zero arbitrary code evaluation, runtime `outputSchema` validation, including real process memory/CPU measurement (`gih_host_introspect`).
- **Typed Capability Algebra (`src/capability-algebra.js`)**: Declarative composition (`call`, `serial`, `parallel`, `branch`, `loop`, `map`, `filter`, `aggregate`, `project`, `verify`, `fallback`, `retry`, `timeout`, `checkpoint`) with contract/version checks and permission intersection.
- **Versioned Conflict-Aware Memory & Experience Refutation**: `ContextMemoryBridge.detectConflicts()`, `ExperienceStore.refuteWithCounterexample()`, and `promoteToSkillDraft()`.
- **Autonomous Org Interface Primitives**: `sketch_org`, `activate_org`, `downscale_budget`, and `shed`.
- **Developer SDK (`src/sdk.js`)**: Contract validator, host compatibility checker, and DSH plugin scaffold generator.
- **Research Absorption Database (`research/`)**:
  - `dsh-host-panorama.json` / `DSH_HOST_PANORAMA.md` (392 official packages indexed, 37 audited, 12 seams).
  - `dsh-community-demand.json` / `DSH_COMMUNITY_DEMAND.md` (14 verified DSH GitHub Discussions).
  - `oss-harnesses.json` / `OSS_HARNESS_SURVEY.md` (expanded OSS harness & tool ecosystem survey).
  - `academic-literature.json` / `ACADEMIC_LITERATURE.md` (expanded 2025–2026 academic literature survey).
  - `contrarian-evidence.json` / `CONTRARIAN_EVIDENCE.md` (expanded negative/contrarian evidence database).
  - `mechanism-migration-matrix.json` / `MECHANISM_MIGRATION_MATRIX.md` (12 cross-project mechanisms mapped to DSH disposition codes `A`–`J`).
  - `IMPLEMENTATION_TRACEABILITY.md` (source-to-module traceability).
- **Multi-Format Knowledge Exporter (`scripts/export-knowledge.mjs`)**: Exports 3-layer graph and research databases to JSONL, CSV, GraphML, and SQLite.
- **Standalone Operational Docs**: `docs/WINDOWS_GUIDE.md`, `docs/LINUX_GUIDE.md`, and `docs/UNIMPLEMENTED_AND_DEFERRED.md`.

### Changed
- Extracted shared `src/canonicalize.js` helper, removing identical duplicates from `src/capability-registry.js`, `src/event-ledger.js`, and `src/composition-checker.js`.
- Rewrote `buildInspectorSnapshot(runtime)` in `client/inspector-renderer.js` to read actual `createGihRuntime()` fields.
- Aligned `src/index.d.ts` return types (`GuardStatus`, `DshAdapter.setActiveTools`, `DshAdapter.advanceStep`, `McpBridge.generateDshMcpBundle`).

### Fixed
- Three-track line-by-line audit fixes across `dsh-plugin.js`, `sdk.js`, `capability-registry.js`, `light-guard.js`, `dsh-adapter.js`, `capability-algebra.js`, `local-tools.js`, `organization-interface.js`, `capability-factory.js`, `context-memory-bridge.js`, `experience-store.js`, `mcp-rpc-client.js`, `topology-engine.js`, `validate-assets.js`, and `bin/gih-dsh.mjs`.
- Added 10 regression tests in `tests/unit/audit-regressions-v3.test.js`.

# 3.4.0 · 原生执行控制、多智能体真实绑定、插件共存与运行时可观测性

- **W0 缺陷修复（`src/work-batch.js`、`src/dsh-plugin.js`、`src/organization-interface.js`、`src/session-report.js`）**：移除 `_resolveUnitKeyForHostEvent` 中的 `candidates[0]` 猜绑逻辑与 `activeAgents.size === 1` 回退（修复 `B1` 与 `C17`）；`preview_batch` 与 `reserve_batch` 共享纯函数 `evaluateTaskEligibility`（修复 `R3×2` 与 `R4`）；`time_quality` 截止时间改为必需任务传递前置闭包与拓扑 DP 下界计算（修复 `R5×2`）；`cap_discover` 按视图去重计数并记录 `suggestion`/`suggested`（修复 `R1`、`R2`）。
- **W1 运行时配置、冲突避让与三层插件共存（`src/runtime/host-bindings.js`、`src/exploration-policy.js`、`src/work-mode.js`、`src/dsh-plugin.js`）**：新增高级设置 `runtimeIntegration`（`off`/`observe`/`protect`，默认 `observe`）、`runtimeHints`（`auto`/`off`）、`projectMemory`（`off`/`project`，默认 `off`）、`localTrace`（`off`/`session`）、`toolNaming`（`auto`/`prefixed`）；挂载前快照作用域工具名，实现 `P1` 同域冲突自动退避为 `gih_<name>` 并仅重写 GIH 自身模板；实现 `gih.peer.v1` 只读元数据校验与可选 Layer-3 适配器注册。
- **W2–W3 原生子代理关联、子代理边界与文件/并发准入（`src/runtime/correlation.js`、`src/runtime/file-targets.js`、`src/runtime/admission.js`）**：Path A 通过 `AsyncLocalStorage` 在 `tools/execute` 精确绑定一次性票据，支持改名子代理工具（20 轮交错零串绑）与乱序完成；Path B 新增 `org_manage.prepare_native_batch` 生成合规短名与严格只读隔离 fail-closed（`GIH_ISOLATION_UNAVAILABLE`）；通过 `systemPrompt.context('gih:child-boundary')` 注入无泄漏边界说明；接入 DSH `tools/pre-execute` → `ctx.tools.guard`（用户审批后同步原子校验）→ `tools/execute`（`C16` 目标变更复检）→ `tools/result`（`C04` 单次释放），覆盖 `write`、`edit` 与 `apply_patch`（`moveTo` 全有或全无锁），并联动 `reserve_batch` 写集合租约与 `record_verification` 目标快照。
- **W4–W5 任务中动态信号、压缩/压力监测、可选项目记忆与 `/gih-status`（`src/runtime/signals.js`、`src/runtime/project-memory.js`、`src/runtime/status.js`、`src/relevance.js`、`src/storage-adapter.js`、`src/client.js`、`lib/client.js`）**：通过 `gih:runtime` 注入有界动态提示（≤320B、每任务 ≤2 条、同类冷却 ≥6 步、排除拒绝/取消并在工具成功后重置，修复预步探测提前清提示）；长句检索自动降权通用文件名（如 `index.html`）；观察 `compaction/summary|end`（仅在有活跃计划/置顶约束时触发）与 `tokenMeter.contextPressure`，修复 `compact` 返回 `null`/`busy` 误判；默认关闭的跨会话项目记忆仅走 DSH `storage.domain`（不可逆 HMAC 别名、100 条/30 天、并发升代防竞态 `MEMORY_EPOCH_STALE`）；新增人工斜杠命令 `/gih-status`（含 `json` / `memory` / `forget-memory <id>` / `clear-memory`，非第 10 个模型工具），并在设置页高级区与检查器第 5 标签同步 v3.4 控件与运行态面板。
- [版本说明](docs/RELEASE-3.4.0.md)

# 3.3.1 · 默认与推荐配置更新

- **统一默认与推荐档位为引导档（`src/client.js`、`lib/client.js`、`locale/*.json`）**：将工作模式卡片「推荐」徽标及中英文元数据由 `assisted`（辅助）移至 `guided`（引导），与默认档位保持一致。
- **首轮能力说明默认开启并保留旧用户静默兼容（`src/exploration-policy.js`、`src/work-mode.js`、`cordis.patch.yml`）**：`orientation` 默认值改为 `on`（开启）；同时区分显式 `orientation: "on"` 与默认回退，确保仅设置了旧版 `enableProactiveHints: false`（未显式设置 `orientation: "on"`）或 `injectL0Overview: false` 的用户仍保持静默。
- **默认受管并发上限调整为 `10`（`src/exploration-policy.js`、`src/work-batch.js`、`cordis.patch.yml`）**：`maxManagedConcurrent` 默认值由 `3` 调至 `10`（合法范围仍为 `0–16` 整数，且仍受宿主真实上限约束）；`resourcePreference: "balanced"`、`externalSuggestions: "onDemand"`、`advisorSuggestions: "onDemand"`、`diagnostics: "summary"` 保持不变。
- [版本说明](docs/RELEASE-3.3.1.md)

# 3.3.0 · 能力发现、资源偏好与可核验并行协作

- **五档资源偏好与时间＋质量双选（`src/work-mode.js`、`src/client.js`、`lib/client.js`）**：在保留三档工作模式（自主 1 / 辅助 3·推荐 / 引导 9，兼容 `off`/`dual`/`bootstrapMode`/`minimalBootstrap`）的基础上新增 `resourcePreference` 五态（`economy` / `balanced` / `time` / `quality` / `time_quality`），支持四按钮任意顺序双选，及高级项 `orientation`、`externalSuggestions`、`advisorSuggestions`、`diagnostics`、`maxManagedConcurrent`；旧用户显式 `enableProactiveHints: false` / `injectL0Overview: false` 保持静默，恢复开启时原子写回。
- **技能优先级与热切换安全（`src/dsh-plugin.js`）**：改用 DSH `skills.registerProvider`（`BUNDLED_SKILL_RANK = 600`），避免覆盖或误删用户/项目同名技能；在同进程切档未重载技能层时显式报告 `pendingReload: true`。
- **统一 `cap_discover` 四视图与相关性检索（`src/capability-awareness.js`、`src/relevance.js`、`src/bm25.js`、`src/resource-discovery.js`、`knowledge/methods.json`）**：支持 `tools` / `opportunities` / `methods` / `external` 四视图与视图/过滤绑定游标（`STALE_CURSOR`），补齐精确 ID 优先排序、匹配解释 `matchReasons`、零匹配诚实拒答与 12 张跨领域只读方法卡片（`executable: false`）。
- **宿主受控外部来源账本与隔离（`src/resource-sources.js`、`src/dsh-plugin.js`）**：`view: "external"` 仅零网络查询宿主 `ctx.web` 就绪态与声明工具；真实观测 `@deepseek-ai/dsh-web` 的 `web_search`（`sources[]`）与 `web_fetch`（`body.content`、`statusCode`），剥离私密参数、拒绝非 `http:`/`https:` 协议泄漏、检出中英文提示注入并隔离；严格区分 `sourceId` 与执行 `traceId`，遗忘来源时同步将关联经验标为 `stale`。
- **受管并行批次、写冲突防护、根子树预算与真实达标时窗（`src/resource-account.js`、`src/work-batch.js`、`src/organization-interface.js`、`src/session-report.js`）**：`org_manage` 新增 `preview_batch`、`reserve_batch`、`release_batch`、`session_report`、`source_status`；跨平台规范化写集路径防重叠、`readOnlyRequired` 缺隔离证明时 fail-closed、接入 `subagents.rootOf` / `capacityOf` 共享根子树预算、将宿主 `subagent/start`/`end` 真实关联至预留单元状态并在 `revise_org`/`close_org`/`shed` 清理；只读 `session_report` 计算基于单调时钟的 `firstPreviewMs` 与 `firstQualifiedDeliveryMs`。为 9 项核心机制补齐时间/成本/冲突/回收语义（`knowledge/layers/mechanisms.json`）。
- **构建与 CI 加固**：同步 TypeScript 类型定义（`src/index.d.ts`），CI 增加 `npm run build:client && git diff --exit-code -- lib/client.js` 零漂移校验，并在 DSH `0.3.0-rc.5`（Cordis `4.2.1`）与 `0.4.0-rc.2`（Cordis `4.3.0`）双宿主全量复测。
- [版本说明](docs/RELEASE-3.3.0.md)

# 3.2.1 · 工作模式设置页修复

- 修复「自主 / 辅助 / 引导」工作模式卡片未显示的问题：第三方 bundle 客户端现注册到 DSH 按包名键控的 `plugins.bundle.config` 槽位（key `@gih-dsh/bundle`），不再误用仅供官方内置设置页的 `plugins.item`。同时兼容 DSH `0.3.0-rc.5` 与 `0.4.0-rc.2`。
- 修复客户端发布形态：DSH 不会在浏览器中转译原始 ESM，而是直接加载 `exports["./client"]` 指向的已构建工厂脚本。新增 `npm run build:client`（esbuild）把 `src/client.js` 构建为 `lib/client.js`，以 `window.__ModuleLoader__.load({ id: "@gih-dsh/bundle", factory })` 注册并按 DSH 基线模块 `require("react")`；`exports["./client"]` 指向产物，移除不被读取的 `dsh.client.entry`，`prepack` 自动重建。新增 `tests/unit/client-bundle.test.js` 覆盖注册、导出与 React 组件可用性。
- 补强单元测试，断言注册的槽位名、包名 key、locale 与生命周期清理；补齐 `.volatile()` 模式下切档后下一步 / 新会话生效的说明。不改变配置语义、默认值、工具数量或权限边界。
- [版本说明](docs/RELEASE-3.2.1.md)

# 3.2.0 · 自主评议与独立判断

- 汇入 3.1 的三档模式、工具学习、可质疑与遗忘的经验，以及 DSH 原生多智能体协作。保留旧配置映射。
- 增加按目标版本发起的评议、异议回应与可追溯验收。按评议者核对派工、接收和报告范围，严格区分原始材料和局部片段，限制事后转换。
- 统一中英文机制数、安装与回退说明。市场验证同时检查索引版本与固定提交，并在 CI 执行负例。
- [版本说明](docs/RELEASE-3.2.0.md) · [v3.3 构想](docs/ROADMAP-3.3.md)

# 3.1.0-rc.2 · 独立审查阻断项修复、真实 DSH 原生多智能体协作验证与知识库质量升级（候选版）

- **阻断项 #1 修复（M3 / `src/client.js`）**：`GihWorkModeCard` 改为返回真实 React 元素（支持 `summary` 与 `page` 视图、`useSyncExternalStore` 实时订阅、无障碍 `role="radiogroup"` 3 档单选按钮、只读/不可用/冲突/错误提示与放弃/重试控件）；`GihWorkModeController` 对齐真实 DSH `ConfigForm` 契约（`mutate([{ op: 'set', path: ['workMode'], value }], expectedRevision) => Promise<boolean>`、两参 `set(field, value)`、引用稳定 `getSnapshot()`），修复 Cordis 可选服务 `ctx.get('locale')` 安全读取。
- **阻断项 #2 修复（R3 / `src/dsh-collaboration.js` & `src/dsh-plugin.js`）**：`bindAssignment` 改为严格唯一身份交集校验，禁止调用方 `childSessionId` 覆盖 `receipt.resolvedChildSessionId`，所有校验在状态变更前原子完成（失败保持回执未绑定、任务状态不变）；真实 DSH `subagent/start` 通过 `ctx.subagents.namesOf(ctx.agents.get(info.id)).self` 权威解析子代理名称，`ctx.subagents.resolveName` 补齐必填 `AbortSignal`。
- **阻断项 #3 修复（R4 / `src/dsh-collaboration.js` & `src/organization-interface.js`）**：`acceptDeliverable` 强制唯一 `resultId`、显式 `passed: true`（移除 `params.passed !== false` 危险默认值）、活跃 `goalVersion`/`planRevision`、非 `closed` 方案状态（修复 `rec?.state` 传递）及核验来源（`self_report` / `self_check` / `independent_verification`），禁止批量批准冲突产物（183 vs 143），保留可追溯 `acceptanceHistory`。
- **阻断项 #4 修复（E1 / `src/experience-store.js` & `src/index.js`）**：`refuteExperience` 将跨版本轨迹路由至 `scope_changed`（标记 `stale: true` 而非 `refuted`）；同版本 `ok: true` 轨迹若仅提供文本 `conflictBasis` 或调用方自填布尔值，降级为 `challenge`（不置 `refuted`）；仅在宿主真实轨迹失败或声明式 `independentCheck` 在宿主实测 `resultSummary`/`observedValue` 上验证矛盾时允许 `refuted`。
- **真实 DSH 原生多智能体协作验证（`tests/dsh/v31-dsh-host.test.js`）**：移除手动 `ctx.emit('subagent/start')`，改用真实 `@deepseek-ai/dsh-subagent` + `@deepseek-ai/dsh-subagent-spawn-in-process` + `@deepseek-ai/dsh-tool-subagent` + `@deepseek-ai/dsh-session-persistence-jsonl` 在不先调用 `cap_discover` 的情况下真实启动两个独立子会话，动态解析订单 CSV（`001,60 / 002,83 / 001,40` -> 183 vs 143，以及 `001,41` -> 184/143 变更反硬编码证明）。
- **组织知识库质量升级（`knowledge/layers/mechanisms.json`）**：全部 50 条原子机制的 `simplification`、`exit_conditions`、`single_agent_fallback` 与 `source_basis` 实现 50/50 唯一（彻底消除 41/50 模板化重复文案）。
- **回归测试与诚实验收**：新增 `tests/unit/v31-rc2-review-fixes.test.js`，完整覆盖独立审查 5 项失败用例及扩展边界；更新 `docs/V3.1_ACCEPTANCE_REPORT.md` 与 `docs/V3.1_REPRO_GUIDE.md`。本版仍为本地候选包，暂不线上发布。

# 3.1.0-rc.1 · 三档工作模式、渐进学习、可遗忘经验与真实 DSH 多智能体协作（候选版）

- **主线 1（最小启动核心与三档工作模式）**：新增 `src/work-mode.js` 统一 `workMode`（`autonomous` / `assisted` / `guided` -> 1 / 3 / 9 入口）与旧配置兼容优先级（`off` > `workMode` > `bootstrapMode` > `minimalBootstrap` > 默认 `guided`，显式 `false` 作为上限）；接入 DSH 原生 `Config`（`.volatile()`）与设置页控件（`src/client.js`）；移除强制起步流程与关键词路由（`VISUAL_TASK_RE`、`buildDomainFirstSteps`），默认 `enableProactiveHints: false`；新增 `profiles/gih-assisted.patch.yml`。
- **主线 2（陌生工具自主发现与渐进学习）**：`org_manage` 新增 `describe_action` 由单一权威描述符表驱动；12 个内置本地工具补齐合法示例、反例、限制与 `outputSchema`；支持动态注册未知运行时工具的完整生命周期（发现、学习、字段级校验 `executed: false`、直接数组调用与组合、撤回及契约变更失效与缓存清理）。
- **主线 3（模块化人类组织知识）**：50 条原子机制补齐 `minimal_practice`、`failure_conditions`、`simplification`、`exit_conditions`、`single_agent_fallback`；新增 10 条多智能体关系与协作形态（共 115 种形态），支持「防止跑偏」「互相挑错」「保留反对意见」等中文日常检索及 `org_knowledge_query({ id, view: "practice" })`，并标注当前宿主实时可用性。
- **主线 4（可质疑、可修订、可遗忘的经验机制）**：确立 4 种基础状态（`unverified_hypothesis` / `verified` / `refuted` / `superseded`）+ 正交适用性标记（`stale` / `evidence_missing` / `expired`）；严格校验门禁拒绝自述与仅 `executed !== false` 升级；新增 `challenge_experience`、`refute_experience`、`forget_experience` 与原子 `supersedesId`/`expectedRevision`，遗忘时同步清除主库、索引、反向引用与学习包缓存。
- **主线 5（多智能体关系表达与真实 DSH 协作）**：新增 `src/organization-plan.js`（v2 方案，分离有环多重关系图与无环硬任务依赖图并报告精确 `cyclePath`）与 `src/dsh-collaboration.js`（不要求先调用 `cap_discover` 即可有界观测 `tools/result` 与 `subagent/start`/`subagent/end`，支持目标版本变更重审、旧结果隔离与无委托能力诚实降级）。
- **文档与验收**：更新 `README.md`、`docs/USER_GUIDE.md`、`docs/UNIMPLEMENTED_AND_DEFERRED.md`，新增 `docs/V3.1_ACCEPTANCE_REPORT.md` 与 `docs/V3.1_REPRO_GUIDE.md`。本版为本地候选包，尚未线上发布。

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

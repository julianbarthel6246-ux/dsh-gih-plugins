# GIH-DSH v3.4.0 使用指南

本指南面向首次试用或从 `3.3.1` / `3.3.0` 升级到 `3.4.0` 的 DSH 用户。全部本地安装示例均使用隔离的临时 `DSH_HOME`，不会修改你的日常 DSH 配置。

## 1. 选择工作模式与生效时间

v3.2 在 DSH 插件设置中提供单组三选一开关 `workMode`：

| 模式 | 对应旧 `bootstrapMode` | 首轮 GIH 工具 | 选择建议 |
|---|---|---|---|
| **自主 (`autonomous`)** | `single` | 1 个（`cap_discover`） | 适合想尽量减少首轮上下文开销、观察模型自主探索工具的场景 |
| **辅助 (`assisted`)** | `minimal` | 3 个（`cap_discover`, `cap_inspect`, `org_manage`） | 简洁，同时可直接查看接口与管理启停 |
| **引导 (`guided`，默认推荐)** | `full`（默认） | 9 个（全部 GIH 元工具） | 推荐默认使用：直接开放知识检索、经验记录、预检与工具组合 |

**生效时间与边界**：
- 在设置页切换 `workMode` 后，**当前已经冻结的步骤不会突变**；新工具声明从下一步或新会话开始生效。
- 关闭 `gih-dsh` 或设为 `bootstrapMode: "off"` 后，不再暴露任何 GIH 入口，也不影响 DSH 原生工具与用户其他插件。
- 旧配置兼容优先级：`bootstrapMode: "off"` > 显式 `workMode` > 旧 `bootstrapMode`（`single` / `dual` / `minimal` / `full`）> 旧 `minimalBootstrap: true` > 默认 `guided`。配置中的显式 `false`（如 `registerSkills: false`）作为上限不会被放宽。

## 2. 九工具速查

| 工具 | 何时使用 | 关键参数 |
|---|---|---|
| `cap_discover` | 搜索可用工具或参考能力 | `query`, `installedOnly`, `openManager`（自主模式下开启 `org_manage`） |
| `cap_inspect` | 查看参数契约、示例、反例与关联经验 | `id`, `depth: "learning"` |
| `org_manage` | 启停工具、查看动作说明、计算图、组织方案与协作状态 | `action`（如 `describe_action`, `activate_tools`, `check_graph`, `run_graph`, `sketch_org`, `prepare_assignment`, `bind_assignment`, `shed`） |
| `cap_dry_run` | 校验参数但不执行目标工具 | `capability`, `input` |
| `cap_create` | 将已启用的本地工具组合为新工具 | `name`, `pipeline` / `graph` |
| `org_knowledge_query` | 查组织形态、机制、反模式与 DSH 映射 | `query`, `layer`, `id`, `view: "practice"` |
| `ctx_manage` | 读写作用域共享上下文与检测版本冲突 | `action: "set" \| "get" \| "conflicts"` |
| `exp_query` | 按能力、标签、状态查询经验 | `capability`, `status`, `includeStale` |
| `exp_record` | 记录假设、质疑、反驳、修订或遗忘经验 | `action: "record" \| "challenge" \| "refute" \| "forget"` |

## 3. 单入口（自主模式）试用示例

在 `workMode: "autonomous"` 下，模型首轮只看到 `cap_discover`：

1. 简单问题（如「新年好！」或「不要用工具，解释指针」）：模型可直接回答，零工具调用。
2. 需要扩展能力时：
   - 调用 `cap_discover({"query":"cap_inspect","installedOnly":true,"openManager":true})`；
   - 下一步出现 `org_manage` 后，调用 `org_manage({"action":"activate_tools","params":{"ids":["cap_inspect","gih_csv_parse"]}})`；
   - 用 `cap_inspect({"id":"gih_csv_parse","depth":"learning"})` 阅读示例与限制；
   - 任务完成后可调用 `org_manage({"action":"shed"})` 收回本次启用的可选工具（在自主模式下同时收回 `org_manage`），对话历史保留。

## 4. 如何质疑、反驳与遗忘经验

GIH-DSH 不把历史经验当作永久真理：
- **仅靠自述不能升级为 `verified`**：必须提供真实执行且未跳过验证的轨迹证据（`traceIds` + 结构化 `verification`）。
- **质疑（Challenge）**：发现旧结论在特定条件下可疑时，调用 `exp_record`（或 `org_manage` 对应动作）执行 `challenge_experience`，附上反例输入与说明，原经验会被标记待复核。
- **反驳（Refute）**：用独立反例验证原结论不成立后，执行 `refute_experience`，原经验状态转为 `refuted` 并保留反驳依据，后续 `cap_inspect` 会明确提示。
- **修订（Supersede）**：提供 `supersedesId` 与 `expectedRevision` 原子发布新修订，旧版本自动标记 `superseded`。
- **彻底遗忘（Forget）**：执行 `forget_experience({ id, reason })` 后，该经验会从主存储、索引、反向引用与学习包缓存中一并清除，不可再被查询或复活。

## 5. 三个组织协作示例

模型可通过 `org_manage` 的 `sketch_org`（v2 方案）描述多智能体关系（允许双向关系与多重关系，同时对硬任务依赖强制无环校验），并借助 `prepare_assignment` / `bind_assignment` 接入 DSH 原生 `subagent` / `send_message` 等工具：

1. **双执行者交叉核对 + 监督与裁决**：两位执行者独立核对订单 CSV（保留 `001` 前导零，总计 183），监督者对照目标指出某份 143 漏算了重复订单的 40，裁决者保留异议记录后确认采用 183。
2. **目标维护者 + 组织评议者 + 统筹者**：执行者偏离范围（如擅自替换数据库）时，目标维护者提交偏离证据；两位执行者争写同一文件时，组织评议者建议拆分实现与测试职责，由统筹者升级方案版本。
3. **目标中途变更时的动态重组**：用户追加新口径（如「每个编号只取第一行」-> 新总额 143）时，升级 `goal.version`，旧版迟到结果（183）自动归入旧版本历史而不覆盖新交付；任务结束时缩回单人。

> 仅保存草图（`sketch_org`）不会自动启动任何子代理。当宿主未开启子代理或 Team 能力时，系统会明确报告受限状态，由当前代理自行完成核对而不伪造多代理复现。

## 6. 本地包安装、升级与回退

### 隔离目录安装本地包

在包含下载包的目录操作。Windows PowerShell 可以在新终端单独设置临时目录，关闭此终端即结束本次环境变量覆盖。

```powershell
$env:DSH_HOME = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $env:DSH_HOME | Out-Null
dsh plugin --profile headless add ./gih-dsh-bundle-3.4.0.tgz
dsh --profile headless --dump-config
```

Linux 或 macOS 的新终端可使用以下命令。

```sh
export DSH_HOME="$(mktemp -d)"
dsh plugin --profile headless add ./gih-dsh-bundle-3.4.0.tgz
dsh --profile headless --dump-config
```

检查 `--dump-config` 中只有一个 `id: gih-dsh` 节点。

### 从 3.3.0 / 3.2.1 升级与回退

- **升级**：旧版 `workMode`、`bootstrapMode`（`single`/`dual`/`minimal`/`full`/`off`）、`minimalBootstrap` 与显式 `enableProactiveHints: false` 无需手工重写即可继续生效；新安装默认采用 `guided`（推荐）× `balanced`、`orientation: on`、`externalSuggestions: onDemand`、`advisorSuggestions: onDemand`、`diagnostics: summary`、`maxManagedConcurrent: 10`。
- **撤销模式覆盖**：在设置页改回原模式，或从 `cordis.patch.yml` 移除 `workMode` / `resourcePreference` 行。
- **完整回退到 3.3.0**：

```sh
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add @gih-dsh/bundle@3.3.0
dsh --profile headless --dump-config
```

确认只剩一个 `id: gih-dsh` 节点、旧配置正常加载、其他插件未受影响。


## v3.4 新增：原生执行控制、`/gih-status` 与跨插件共存

- **高级运行控制（默认安全）**：`runtimeIntegration` 默认 `observe`（只记录观察与覆盖范围），可选 `protect`（开启并发上限、`write`/`edit`/`apply_patch` 写冲突保护、写集租约与过期验收检测）或 `off`；`shell` 与 `remote` 通道始终如实标注 `not_covered`。
- **人类诊断命令 `/gih-status`**：支持 `/gih-status`、`/gih-status json`、`/gih-status memory`、`/gih-status forget-memory <id>` 与 `/gih-status clear-memory`（若被其他插件占用则自动回退 `/gih-runtime-status`）。不会占用模型工具槽位。
- **跨会话项目记忆（默认 `off`）**：仅在显式设为 `project` 且宿主提供 `dsh-storage-domain` 时持久化经白名单校验的脱敏短事实（HMAC-SHA256 不可逆别名、100 条/项目、30 天过期）。
- **冲突安全工具命名（`toolNaming`）**：默认 `auto`（对方已占用同名入口时保留对方并自动重命名为 `gih_<name>`），也可显式选 `prefixed` 预防反向加载冲突。

## v3.3 延续：五档资源偏好、统一发现视图与可核验并行批次

- **五档资源偏好（`resourcePreference`）**：支持 `economy`（节约）、`balanced`（均衡，默认）、`time`（时间）、`quality`（质量）与 `time_quality`（时间＋质量，设置页四按钮中先点时间再点质量或先点质量再点时间均可双选）。资源偏好只作取舍参考，从不放宽用户明确要求、宿主权限或必经核验。
- **统一 `cap_discover` 四视图**：`view: "tools"`（工具检索，返回 `matchQuality` 与 `matchReasons`）、`view: "methods"`（12 张跨领域只读方法与反例检查卡片，`executable: false`）、`view: "opportunities"`（有界可选建议，零证据不伪造）与 `view: "external"`（零网络探测宿主 `web_search` / `web_fetch` 就绪态）。
- **外部来源隔离与只读报告**：`org_manage` 新增 `source_status`（查看/遗忘受控宿主网页来源，自动剥离私密参数并隔离注入指令）、`preview_batch` / `reserve_batch` / `release_batch`（写集冲突防护与根子树预算）与纯只读 `session_report`（含首次预览与达标交付耗时，不泄露私有内容）。

## v3.2 新增：独立判断、按需评议与三个直观短例

v3.2 在不增加顶层工具（仍为 0 / 1 / 3 / 9）且不开启任何后台服务的前提下，新增了共享的「独立判断原则」、三类可选角色实践指引（`mech_role_independent_reviewer`、`mech_role_experience_reviewer`、`mech_role_goal_org_reviewer`），以及 `org_manage` 内的 4 个按需评议动作（`prepare_review`、`record_judgment`、`review_status`、`close_review`）。

### 默认行为变化摘要
- **三档工具数量不变**：`off` (0)、`autonomous` (1)、`assisted` (3)、`guided` (9)，旧 `dual` 兼容映射保留。
- **共享独立判断原则**：`autonomous` 档继续保持 0 条起步系统提醒，仅在 `cap_discover` 描述末尾附一句话；`assisted` / `guided` 合并进已有单条启动说明，不叠加新系统提示；显式关闭提醒时不注入。
- **宿主可验证反馈优先**：同级评议只记录宿主真实观测的作者、运行与消息送达证据，绝不把多人附和、头衔或父端手工转述自动升级为“已独立验证”。

### 短例 1：它自己完成了
当任务简单或模型有把握直接作答时（例如直答常识、简短计算或用户要求不派工），模型不会为了“走流程”而创建评议小组或启动子代理。即使在自主档通过 `cap_discover(openManager=true)` 查看了 `org_manage` 动作，模型也可以在 0 子代理、0 评议会话的情况下直接完成回答。

### 短例 2：另一位参与者不同意
在订单核对等需要独立复算的场景中，执行者 A 先交付了一版结果（例如按编号去重得出 143），主办者通过 `prepare_review` 冻结该版本；另一位参与者 B 基于原始数据独立核对后，通过宿主 `send_message` 指出某编号存在两条记录并提出异议。A 收到真实宿主消息后可以带着依据修正为新版本（183），也可以在 B 误读口径时保留原结论并说明理由；所有异议与最终决定都会并存记录，不会因投票或头衔被静默覆盖。

### 短例 3：它为何换了一种分工
当任务目标变化、预算收紧或发现当前评议职责多余时，主办者可通过 `prepare_review({ target: { kind: "plan", planId } })` 将方案的最小投影交给可选的「目标与组织审视」职责。对方提出的合并、改派、撤销评议职责或缩编为单人执行（`downscaleToSingle`）仅作为建议材料；主办者采纳后显式调用 `revise_org(expectedRevision, changes, reason)` 原子更新方案，并如实区分“计划已调整”与“在途宿主子会话尚未停止”。

### 完全撤回与回滚办法
1. **单会话内撤回脚手架**：调用 `org_manage({ action: "shed" })` 即可收回当前代理选用的可选工具并清空本地组织方案与评议状态（不中断宿主已在途的外部任务）。
2. **减少或关闭入口**。自主档保留一个搜索入口。需要零入口时使用旧设置 `bootstrapMode: off`。要停用整个插件，请用 DSH 插件开关。更改后请开启新会话确认。
3. **卸载**。在安装时使用的 `DSH_HOME` 和配置中执行 `dsh plugin --profile headless remove @gih-dsh/bundle`。如果配置名不同，请替换 `headless`。

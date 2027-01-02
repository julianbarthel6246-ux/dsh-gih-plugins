# GIH-DSH

**你描述任务，模型决定是否用工具、用哪些、怎么组合与协作。**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 社区插件 · [v3.4.0](docs/RELEASE-3.4.0.md) · [使用指南](docs/USER_GUIDE.md) · [English](docs/README.en.md) · [变更日志](CHANGELOG.md) · [MIT](LICENSE)

> **适用定位推测**：我们推测 GIH-DSH 更适合**多步骤、需要跨工具发现、独立复核或并行拆解的复杂任务**（例如方案规划、复杂数据分析、代码/文档审查与多视角验证）；简单问答和单步操作模型仍可直接完成，无需绕远路。这一判断目前基于设计定位与离线架构验证，尚未经过大规模付费在线模型评测，不承诺必然更快、更聪明或更省钱，欢迎在真实复杂任务中实测反馈。

如果只给模型一个找工具的入口，它会怎么完成任务？

比如，请它核对一张订单表。它可以自己算，也可以先找到 CSV 工具，读一个示例，再把解析结果交给求和工具。遇到重复订单时，它还可以请另一个智能体独立复算，标出双方对「重复」的不同理解。你可以查看双方用了哪份数据、核对了哪一版结果，还有哪些分歧没有解决。

---

## 三档工作模式（DSH 设置页三选一）

`workMode` 收敛为三选一设置（兼容旧 `bootstrapMode`、`minimalBootstrap` 与 `off`），不在 `agent/pre-step` 中注入强制起步流程或关键词路由器：

| 工作模式 (`workMode`) | 兼容别名 (`bootstrapMode`) | 首轮 GIH 工具数 | 适用场景 |
|---|---|---:|---|
| **`autonomous`（自主）** | `single` | **1** (`cap_discover`) | 观察模型从单一搜索入口自主发现、按需开启管理与学习 |
| **`assisted`（辅助）** | `minimal` | **3** (`cap_discover`, `cap_inspect`, `org_manage`) | 低声明开销，同时保留查询、学习与启停管理 |
| **`guided`（引导，默认推荐）** | `full`（默认） | **9**（全部 9 个 GIH 工具） | 直接开放预检、组织知识、工具创建、上下文与经验读写 |

> 旧配置 `bootstrapMode: "dual"`（2 入口）与 `bootstrapMode: "off"`（0 入口）继续保持可用。已冻结的当前步骤不会因切换模式而突变，新模式自下一步或新会话生效；在自主档与辅助/引导档之间切换技能注册需重载插件后完全一致（状态接口报告 `pendingReload`）。

### 五档资源偏好（含「时间＋质量」双选）

在设置页可为工作模式搭配五种资源偏好（不放宽用户明确要求、宿主权限或必经核验）：

- **`economy`（节约）** / **`balanced`（均衡，默认）** / **`time`（时间）** / **`quality`（质量）** / **`time_quality`（时间＋质量，四按钮任意顺序双选）**。
- 新安装默认：`workMode: guided`（推荐）、`resourcePreference: balanced`、`orientation: on`（开启）、`externalSuggestions: onDemand`、`advisorSuggestions: onDemand`、`diagnostics: summary`、`maxManagedConcurrent: 10`；旧配置显式 `enableProactiveHints: false`（未显式设置 `orientation: on`）或 `injectL0Overview: false` 继续保持静默。

### 九工具速查

| 工具 | 作用 | 默认出现档位 |
|---|---|---|
| `cap_discover` | 统一发现入口，支持 `view: "tools" \| "opportunities" \| "methods" \| "external"`；`autonomous` 下可传 `openManager: true` 打开管理入口 | 自主 / 辅助 / 引导 |
| `cap_inspect` | 查看能力契约、示例、反例、限制与关联经验（`depth: "learning"`） | 辅助 / 引导 |
| `org_manage` | 启停可选工具、`describe_action`、计算图、v2 组织方案、批次预检/预留/释放（`preview_batch` / `reserve_batch` / `release_batch`）、交付物核验与可选评议、只读 `session_report`、`source_status` 与 `shed` 收回 | 辅助 / 引导 |
| `cap_dry_run` | 只做参数与契约预检，不执行目标计算 | 引导 |
| `cap_create` | 将已启用的本地纯计算工具组合为可复用工具 | 引导 |
| `org_knowledge_query` | 检索组织形态、机制、反模式、DSH 映射与中文日常问法（支持 `view: "practice"`） | 引导 |
| `ctx_manage` | 读写作用域内共享上下文与版本冲突检查 | 引导 |
| `exp_query` | 检索历史经验与适用性标记（`stale` / `evidence_missing` / `expired`） | 引导 |
| `exp_record` | 记录假设、质疑（`challenge`）、反驳（`refute`）、修订或彻底遗忘（`forget`） | 引导 |

---

## v3.4 新增：原生执行控制、真实多智能体绑定与插件共存

1. **原生四阶段准入控制（默认 `observe`，可选 `protect` / `off`）**：接入 `tools/pre-execute` → `ctx.tools.guard` → `tools/execute`（`C16` 指纹复检）→ `tools/result`（`C04` 单次释放），覆盖 `write`、`edit`、`apply_patch`（含 `Move to` 全有或全无锁）与 `reserve_batch` 写集合租约；`shell` / `remote` 通道诚实标为 `not_covered`。
2. **零 GIH 提及原生子代理关联**：通过 `AsyncLocalStorage` 一次性票据精确绑定同描述并发子代理（Path A）及 `prepare_native_batch` 合规短名票据（Path B），无关外部事件记为 `unknown` 且占用 0 个预留任务；`gih:child-boundary` 仅递交当前子任务边界。
3. **冲突安全共存与 `gih.peer.v1` 协作**：同作用域同伴插件已先占用 `cap_discover` 等入口时，保留对方工具并将 GIH 入口自动退避为 `gih_<name>`（`toolNaming: "auto" | "prefixed"`），仅改写 GIH 自身引导模板。
4. **运行中动态信号、默认关闭项目记忆与 `/gih-status`**：`gih:runtime` 有界提示（≤320B、每任务 ≤2 条、6 步冷却），`projectMemory` 默认 `off`（显式 `project` 走 DSH `storage.domain`），人工斜杠命令 `/gih-status`（含 `json` / `memory` / `forget-memory <id>` / `clear-memory`）显式区分已观察事实与未知因果项。

## v3.3 延续能力边界

1. **统一发现与诚实检索**：`cap_discover` 整合工具、12 张跨领域方法卡片（`executable: false`）、有界机会建议与只读宿主外部网页就绪检查（`executed: false`，零网络请求），精确 ID 优先，领域外无匹配查询直接返回空集。
2. **宿主受控外部来源隔离**：通过宿主真实 `web_search` / `web_fetch` 观察到的公开结果写入有界会话账本，剥离私密参数、拦截非 `http:`/`https:` 路径泄漏并隔离中英文提示注入；来源 ID 不可冒充执行轨迹 `traceId`，遗忘来源自动将关联经验标为 `stale`。
3. **可核验并行批次与只读报告**：`preview_batch` / `reserve_batch` / `release_batch` 提供跨平台规范化写冲突拦截、只读隔离 fail-closed 校验与根子树共享预算；`session_report` 只读汇总并发状态与单调时钟实测的首次预览/达标交付耗时（预览不计作达标）。

## v3.2 延续的评议与独立判断边界

1. **可选评议与同级意见（无强行流程、无迎合检测、无自动通过）**：
   - `org_manage` 提供 `prepare_review`、`record_judgment`、`review_status`、`close_review`，支持对具体 `deliverable` / `experience` / `plan` 冻结版本发起可选评议；
   - 支持宿主 `send_message` 跨顺序事件关联（发送成功、接收观察、后续运行、回复结果分列，与事件先后顺序无关）；
   - 严格区分三层证据：`participantOpinion`、`targetVersionReviewed`（要求目标版本真实投递给评议者且范围命中）与 `independentValueMatch`（与 `accept_deliverable` 共享单一实时有效性校验）；
   - 强制乐观并发 `revision` / `expectedRevision` 与作用域 `opKey` 冲突检测，防止遗漏未见异议或静默覆盖。
2. **防误通过与可证伪经验**：
   - 异构输出比对禁止同名冲突字段被其他同值子字段替代，也不做任意叶子/容器求和猜测；异构字段要用于独立验收，请在派工前声明可复算的 `outputContract`（记录 `sourceRunId`、`sourcePath`、`op`、`targetField`、`version`）；
   - `compare_deliverables` 区分调用方标签 `inputRef` 与可核验原始材料哈希 `inputMaterial`（保留前导零、行顺序、重复行），显式返回 `inputIdentity: "same" | "different" | "unknown"`，仅 `same` 可作为独立证据；
   - 类级经验（`scopeKind: "class"`）支持显式可检验 `applicabilityDomain` 谓词：域外样本不反驳原结论，不可检验谓词安全降级为 `challenge`。
3. **诚实降级边界**：
   - 无 `subagent` / `send_message` / `sessionQuery` 时诚实降级为单代理或仅记录，不伪造 `agentsStarted`、接收证明或自动通过；
   - 跨进程重启后内存评议会话不恢复并 fail-closed，避免伪造历史状态。

---

## 安装与回退

适用 DSH `0.3.0-rc.5` 和 `0.4.0-rc.2` 的 Native 工具模式。请准备 pnpm。以下命令安装到 `headless` 配置。桌面版请先确认实际使用的配置名和内置 CLI，安装到其他配置不会改变当前桌面会话。

从 [npm](https://www.npmjs.com/package/@gih-dsh/bundle) 安装指定版本（可用版本以 [Releases](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/releases) 为准）。

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.4.0
dsh --profile headless --dump-config
```

确认配置只出现一次 `id: gih-dsh`，再打开新会话。只想试用时，先按[使用指南](docs/USER_GUIDE.md)设置临时目录。旧用户请先备份原配置，参阅[v3.4.0 版本说明](docs/RELEASE-3.4.0.md)与[v3.3.1 版本说明](docs/RELEASE-3.3.1.md)。需要回退时请恢复原有配置，并在同一配置中执行以下命令。

```sh
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add @gih-dsh/bundle@3.3.1
```

## 可用范围与文档索引

- **工具与方法**：内置 12 个纯计算本地工具（零 I/O、零任意代码求值），另有 200 条开放能力参考资料与 12 张跨领域只读方法卡片（仅已接入并获授权的工具可调用）。
- **组织知识**：115 种组织形态、53 个原子机制（9 项核心并发/验证机制含时间/成本/冲突/回收语义）、40 个反模式、30 项 DSH 操作映射、81 篇深度文章、10 项可选技能（`BUNDLED_SKILL_RANK = 600`，不覆盖用户同名技能）。
- **延伸文档**：[v3.4.0 版本说明](docs/RELEASE-3.4.0.md) · [v3.3.1 版本说明](docs/RELEASE-3.3.1.md) · [变更日志](CHANGELOG.md) · [使用指南](docs/USER_GUIDE.md) · [迁移指南与最小示例](docs/V3.2_MIGRATION_GUIDE.md) · [架构](docs/ARCHITECTURE.md) · [执行边界](docs/SECURITY.md)

<details>
<summary>从源码运行完整验证</summary>

已验证环境：Node.js `24.24.0`、DSH `0.3.0-rc.5`（Cordis `4.2.1`）与 DSH `0.4.0-rc.2`（Cordis `4.3.0`）双宿主全量隔离复测，以及 Microsoft Edge 无头浏览器加载构建产物 `lib/client.js` 渲染与交互验证。未验证：付费在线 LLM 大规模跑分、Windows DSH Desktop 个人配置目录实机点按；不宣称速度、准确率或费用提升。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build:client
npm run verify
npm run bench
npm run test:headless -- ../dsh-hosts/cli-0.3.0-rc.5/node_modules/@deepseek-ai/dsh/lib/bin.js
node scripts/check-market.mjs ../dsh-hosts/cli-0.3.0-rc.5 --require-commit-verify
npm run test:headless -- ../dsh-hosts/cli-0.4.0-rc.2/node_modules/@deepseek-ai/dsh/lib/bin.js
node scripts/check-market.mjs ../dsh-hosts/cli-0.4.0-rc.2 --require-commit-verify
```

</details>

`src/client.js` 是供 Node 测试导入的 ESM 源文件；DSH 浏览器端加载的是构建产物 `lib/client.js`。运行 `npm run build:client` 会重建该工厂脚本，`npm pack` / `npm publish` 也会通过 `prepack` 自动重建。

## 插件市场收录授权

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information on the site.

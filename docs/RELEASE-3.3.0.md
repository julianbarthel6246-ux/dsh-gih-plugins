# GIH-DSH v3.3.0 · 能力发现、资源偏好与可核验并行协作

v3.3.0 在保持三档工作模式（1 / 3 / 9 初始入口、`off` 0 入口与旧配置兼容）的基础上，新增五档资源偏好（含「时间＋质量」双选）、统一 `cap_discover` 四视图与相关性检索、宿主受控外部来源账本与提示注入隔离、受管并行批次预检/预留/写冲突防护与根子树预算，以及只读会话报告与真实达标时窗计算。

## 主要变更

### 1. 三档工作模式 + 五档资源偏好（含时间＋质量双选）
- 保留 `workMode` 三选一（`autonomous` 1 入口 / `assisted` 3 入口·推荐 / `guided` 9 入口·新安装默认）及 `off` / `dual` / `bootstrapMode` / `minimalBootstrap` 兼容优先级。
- 新增 `resourcePreference` 五态（`economy` 节约 / `balanced` 均衡 / `time` 时间 / `quality` 质量 / `time_quality` 时间＋质量），支持客户端四按钮交互（时间与质量可任意顺序双选为 `time_quality`），以及高级折叠项 `orientation`、`externalSuggestions`、`advisorSuggestions`、`diagnostics`、`maxManagedConcurrent`（上限 1–16，默认 3）。
- 首轮简短能力说明按当前档位与偏好输出单条定位提示（无关键词硬路由，不强制调用任何工具），旧用户显式 `enableProactiveHints: false` 或 `injectL0Overview: false` 继续保持静默。
- 技能注册改用 DSH `skills.registerProvider`（`BUNDLED_SKILL_RANK = 600`），避免覆盖或误删用户/项目同名技能；在同进程切档需要重载技能注册时显式标注 `pendingReload: true`。

### 2. 统一 `cap_discover` 四视图与相关性检索
- `cap_discover` 支持 `view: "tools" | "opportunities" | "methods" | "external"`，分页 `cursor` 与视图/过滤/目录修订严格绑定（失配返回 `STALE_CURSOR`）。
- 检索引擎结合短语/子串匹配、BM25 与精确 ID 优先排序，返回 `matchQuality`（`strong` / `partial` / `none` / `browse`）与非空 `matchReasons`；领域外或无匹配查询诚实返回空集而不虚构工具或伪机会卡片。
- 新增 12 张跨领域方法与可证伪检查视角卡片（`knowledge/methods.json`），仅作启发式参考（`executable: false`），永不冒充已安装或可执行工具。

### 3. 宿主受控外部网页来源账本与隔离
- `cap_discover({ view: "external" })` 只探测当前宿主原生 `web_search` / `web_fetch` 的可见性与就绪度（`executed: false`，零网络请求），绝不自行发网或替代宿主授权。
- 真实宿主执行 `web_search`（兼容 `@deepseek-ai/dsh-web` `sources[]`）与 `web_fetch`（兼容 `body.content`、`url`、`statusCode`）后，自动将脱敏元数据记录至每会话有界 `ExternalSourceLedger`（剥离私密查询参数、拒绝非 `http:`/`https:` 协议泄漏本地路径、屏蔽私有地址、检出中英文提示注入与安装指令并隔离）。
- 外部来源 `sourceId` 与执行轨迹 `traceId` 严格分离：资料不能充当执行证明；遗忘来源（`source_status({ forget: true })`）会同步将引用该来源的经验标记为 `stale`。

### 4. 受管并行批次、写冲突防护、根子树预算与只读报告
- `org_manage` 新增 `preview_batch`、`reserve_batch`、`release_batch`、`session_report`、`source_status` 动作，不增加顶层入口工具数。
- 批次预留（`reserve_batch`）锁定并发名额与规范化写集路径（跨平台统一相对/绝对路径与大小写别名检查），拒绝重叠写集与无可靠只读隔离时的 `readOnlyRequired` 派工（fail-closed）；支持 `opKey` 幂等重放与异参冲突检测。
- 在支持 `subagents.rootOf` / `capacityOf` 的 DSH 宿主上，同一根任务子树共享 `ResourceAccount` 预算；宿主 `subagent/start` / `subagent/end` 真实推进预留单元状态并在 `revise_org` / `close_org` / `shed` 时同步推进 epoch 或释放预留，无名额泄漏。
- `session_report` 为纯只读汇总（不自增事件计数、不泄露原始用户输入/URL/凭据），可输出基于真实交付物与独立核验单调时钟计算的 `firstPreviewMs` 与 `firstQualifiedDeliveryMs`（预览永不计作达标交付，后到不通过核验会保守撤销先前通过状态）。
- 为 9 项核心并发/验证机制补齐时间成本、冲突风险、回收与退回语义（`knowledge/layers/mechanisms.json`）。

## 兼容范围、安装与回退

适用 DeepSeek Harness `0.3.0-rc.5`（Cordis `4.2.1`）与 `0.4.0-rc.2`（Cordis `4.3.0`）的 Native 工具模式，Node.js `^24.22.3 || >=26.13.1`，需准备 `pnpm`。

### 从 npm 安装或升级（以 `headless` 配置为例）

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.3.0
dsh --profile headless --dump-config
```

确认输出中仅出现一次 `- id: gih-dsh` 后再打开新会话。桌面版请确认实际使用的配置名，升级后若设置页仍显示旧界面，请完全重启 DSH Desktop。

### 离线安装

下载 Release 附带的 `gih-dsh-bundle-3.3.0.tgz` 并核对 `SHA256SUMS` 后在隔离或目标配置执行：

```sh
dsh plugin --profile headless add ./gih-dsh-bundle-3.3.0.tgz
```

### 回退到 v3.2.1

升级前请备份原配置；如需回退：

```sh
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add @gih-dsh/bundle@3.2.1
dsh --profile headless --dump-config
```

## 验证范围与已知限制

- **已验证**：
  - 全套离线测试（资产校验、单元/集成/安全/端到端测试、示例、行为评测、TypeScript 严格类型检查）与客户端产物零漂移构建（`npm run build:client && git diff --exit-code -- lib/client.js`）。
  - 双宿主真实锁定依赖验证：在独立隔离副本中分别锁定全部 22 个依赖至 DSH `0.3.0-rc.5` + Cordis `4.2.1` 与 DSH `0.4.0-rc.2` + Cordis `4.3.0`，通过全部宿主测试（含真实 `AgentLoop` + `org_manage` + 本地只读双到达屏障并行重叠复算、真实 `OrganizationInterface` 达标时窗复算、技能 `BUNDLED_SKILL_RANK=600` 优先级）、外部 12 份旧版夹具与 22 项首轮请求候选夹具、60 项目录检索回归与 28 项未见跨领域查询评测、双版本 CLI `probe33`（15 组合重启读回与卸载）、`test:headless`、`check-market --require-commit-verify` 及 `3.2.1 -> 3.3.0 -> 3.2.1` 升级回退。
  - 真实 Microsoft Edge 无头浏览器加载构建产物 `lib/client.js`（`window.__ModuleLoader__` + React 19 + ReactDOM），验证 `plugins.bundle.config` 槽位、推荐辅助档徽标、15 组合与双向双选点击、重启读回、只读与版本冲突提示及卸载清理。
- **未验证 / 已知限制**：
  - 未在付费在线 LLM 上运行大规模自动跑分；本版本不宣称模型更快、更聪明或更省钱。
  - 未在 Windows DSH Desktop 图形界面上直接点击操作用户个人配置目录（以避免触碰个人配置）；浏览器级实测已完成于 Edge 无头环境，桌面实机点击按需在隔离 `DSH_HOME` 复核。
  - `org_manage` 内存态评议与批次预留不跨进程持久化，进程重启后按 fail-closed 处理。

[使用指南](USER_GUIDE.md) · [English README](README.en.md) · [问题反馈](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/issues)

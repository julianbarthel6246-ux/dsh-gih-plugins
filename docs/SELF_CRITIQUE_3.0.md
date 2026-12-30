> 以下为 rc.1 历史资料。当前统计、接入方式和能力边界见 [README](../README.md) 和 [使用指南](USER_GUIDE.md)。

# GIH-DSH 3.0.0-rc.1 架构自评与诚实边界声明

## 1. 本版本已实质落地的工程能力

1. **五档可切换最小启动核心与真正延迟加载（Lazy Bootstrap）**
   - 支持 `bootstrapMode`: `'off'`（0 入口）/ `'single'`（1 入口 `cap_discover`，~115 tokens）/ `'dual'`（2 入口，~461 tokens）/ `'minimal'`（3 入口，~542 tokens）/ `'full'`（9 入口，~1,462 tokens），且保持零任务路由器、零强制工作流。
   - 启用 `lazyBootstrap: true` 后，启动时间从 ~63ms 降至 **~1.4ms（~45× 加速）**，在直接求解路径上零读取静态目录与知识库文件。
2. **三层人类组织知识库与反模式库（251 项实质条目）**
   - 保留原有 81 篇 9 大学科深度 Markdown 条目，新增 `knowledge/layers/` 四张结构化图谱表：80 种跨 13 学科组织形态（Layer 1）、30 种可组合原子机制（Layer 2）、30 项真实 `@deepseek-ai/dsh@0.4.0-rc.2` 可执行操作（Layer 3）以及 30 项跨学科与大模型多智能体反模式（Antipatterns）。
   - 支持前向（`traceFormToDsh`）、反向（`traceDshToForms`）、症状诊断（`diagnoseAntipattern`）与多维属性筛选（`filterForms`），全部严格定位为探索启发，绝非固定决策树。
3. **12 项真实纯计算本地工具与十态能力生命周期**
   - 零 I/O、零代码求值、全运行时 `outputSchema` 校验：覆盖文本分词/词频/Diff/Markdown 大纲、描述统计/单位换算/有向图算法、声明式 JSON 查询/CSV 解析/Schema 推断、静态 JS/TS 词法符号分析，以及真实进程内存/CPU 测量（`gih_host_introspect`，明确标注 `measurementSource: "measured"`）。
   - `CapabilityRegistry` 严格区分 10 种生命周期状态（`discovered_catalog_only` 至 `withdrawn`），杜绝将未安装参考目录误报为已连接能力。
4. **声明式类型化能力代数（Typed Capability Algebra）**
   - `src/capability-algebra.js` 支持 `call`、`serial`、`parallel`、`branch`、`loop`（有界）、`map`、`filter`、`aggregate`、`project`、`verify`、`fallback`、`retry`、`timeout`、`checkpoint`，具备静态契约/版本锁定与权限交集（无提权）校验，默认禁止执行模型生成的任意 JS/Python。
5. **版本化冲突感知工作记忆、经验反例推翻与自主卸下框架（`shed`）**
   - `ContextMemoryBridge` 支持版本号、作用域、TTL 与显式冲突记录（`detectConflicts`）。
   - `ExperienceStore` 支持反例轨迹推翻（`refuteWithCounterexample`）与已验证经验导出为待审 `SKILL.md` 草稿（`promoteToSkillDraft`）。
   - `org_manage` 明确区分草图组织（`sketch_org`）与运行组织（`activate_org`），支持预算突发缩容（`downscale_budget`）与一键卸下框架（`shed`）。
6. **开发者 SDK 与全球实证调研库**
   - `src/sdk.js` 提供契约校验器、宿主兼容性检查器与 DSH 插件脚手架生成器。
   - `research/` 沉淀 DSH 0.4.0-rc.2（392 个官方包）全景复用矩阵、13 个开源 Harness 对比、27 篇前沿文献及 12 项反方实证约束。

## 2. 诚实边界与当前未证明事项

- **测试层级严格区分**：本仓库所有自动化测试覆盖静态校验、单元测试、独立模拟宿主、官方 `@deepseek-ai/dsh@0.4.0-rc.2` 组件宿主测试、脚本化 Provider `AgentLoop` 测试、十大开放挑战测试与官方 `dsh` Headless CLI 启动验证；**未包含真实线上大语言模型（Real LLM API）的端到端评估**（因沙箱环境不持有用户 API Key，且绝不伪造真实 LLM 运行数据）。
- **知识库规模说明**：当前结构化+深度条目总计 251 项（81 篇深度 MD + 170 项三层结构化节点），严守"宁缺毋滥、禁止同义改写凑数"原则，留出清晰的增量贡献结构供社区持续扩展至 500–1000 项。
- **插件安全边界**：正如我们在 DSH 宿主审计中发现的，DSH 自身目前没有插件级能力沙箱；GIH-DSH 在插件内部通过权限交集、默认禁用任意代码执行和纯计算工具约束最小化风险，但无法替代操作系统级隔离（Linux `bubblewrap`+Landlock / macOS Seatbelt / 容器）。

# rc.2 的宿主边界与数据流

DSH 调用链从 src/dsh-plugin.js 的 apply 挂载开始，复用官方工具服务。没有任务分类器。原生工具是否能执行由宿主决定。插件只控制自己的声明与本地计算。

## 状态与可见性

- bootstrapMode 控制 GIH 初始工具数量。off 不挂载。single 能按 Agent 显式打开与收回 org_manage。dual、minimal、full 分别常驻 2、3、9 项。默认 full，旧配置 minimalBootstrap 为真时选 minimal，显式 bootstrapMode 优先。
- 一次 ToolStep 只使用已捕获的声明。新增工具要等下一步。用另一个 Agent 或前一步快照不能继承刚授予的可见性。
- 在 src/organization-interface.js 中，activate_org 采用草图，不执行节点。shed 清理选用工具、当前图与草稿，保留历史、快照、记忆及落在宿主的效果。上下文限额只覆盖插件估算，插件不控制 DSH 全局计费。
- 经验提供按版本、契约和反例判断的提示。授权只表示已配置，可调用状态、成功记录和验证依据须分开判断。cap_dry_run 不运行目标计算。状态信息不自动生成训练数据或改变模型权重。

## 组合执行

cap_create 创建可在后续步骤调用的具名组合，成员沿用原有校验。org_manage 的 run_graph 接受一次性声明式计算。src/native-graph.js 只开放 call、serial、parallel、branch、filter、aggregate、project、verify。每个 call 都必须在当前 Agent 的当前步骤经已激活的本地 optional 计算接口转发。不能把控制接口、宿主其他工具、任意代码或动态组合当成成员。graph 限 24 个节点、深度 8、并行分支 2 至 4。参数及单个中间值上限 64 KiB，最终回复还受输出设置约束。这些检查没有提供进程级内存隔离。

check_graph 核对结构、成员和权限，不推断所有运行时数据。真正执行会重新核对契约，跨请求如需锁定成员需传 pinnedVersion 或 pinnedContractHash。verify 只判断给定条件。调用者自行负责选择有意义的预期值。

## SDK 边界

独立 SDK 的代数求值器为可信开发者使用。loop、map、fallback、retry、timeout、checkpoint 未开放到上述 Native 图。检查点保存数据，恢复会从图首重新执行，不能承诺跳过已经完成的步骤。SDK 模拟宿主、MCP、路由、子代理草图和演示 Inspector 不能证明 DSH 已接入同等功能。详见 [使用边界](SECURITY.md)。

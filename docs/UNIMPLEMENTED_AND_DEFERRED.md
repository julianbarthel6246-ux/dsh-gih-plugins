> 以下内容保留候选版当时的记录。正式版功能与限制见[版本说明](RELEASE-3.2.1.md)。

# 未完成、无法验证与暂缓项目清单（v3.1.0-rc.1）

本文档遵循诚实工程边界原则，明确列出当前 `3.1.0-rc.1` 候选版中尚未完成、受环境限制无法验证或主动暂缓的事项。

## 1. 受环境限制无法验证（UNVERIFIED）

- **真实 Windows / macOS 桌面端（Electron UI）手动点击回归**：
  - 当前全部自动化测试、双版本 CLI 安装/卸载与 `check-headless` 均在 **Linux x64 + Node.js `v24.24.0`** 下完成。
  - `src/client.js` 使用 `ctx.configForms.whileServed` 与 `ctx.slots.register('plugins.bundle.config', { key: '@gih-dsh/bundle' }, ...)` 挂载三档工作模式卡片。DSH `0.3.0-rc.5` 与 `0.4.0-rc.2` 的 `plugins.bundle.config` 都是按包名键控的槽位；`plugins.item` 只供官方内置设置页使用，第三方 bundle 的详情页不会渲染它（3.2.0 因此不显示卡片，3.2.1 修正）。同一修复还补上了 DSH 要求的客户端工厂构建：`exports["./client"]` 指向 `window.__ModuleLoader__.load` 包装后的 `lib/client.js`，而不是原始 `src/client.js`。已在 Windows DSH Desktop `0.4.0-rc.2` 实测卡片可见、可切换并写入 `workMode`。
- **真实在线大模型（Paid LLM API）多轮开放行为评测**：
  - 沙箱环境不持有用户 API Key，因此 `tests/dsh/`、`test:headless` 与多智能体协作验收均采用**离线脚本化 Provider** 驱动真实 DSH Agent Loop 与 Native Tool Registry，验证接口、协议、隔离与状态机正确性，而非测量真实线上模型的自发决策质量或费用。
- **DSH 外部真实 Team / 多进程子代理并发压测**：
  - 当前在真实 DSH TestKit 与脚本化子代理工具上验证了双子会话启动、交叉反馈、乱序到达、迟到旧版本隔离与降级逻辑；尚未在带真实远程网络延迟的多进程 Team 后端下做长时压力测试。

## 2. 受宿主能力限制的边界（LIMITED）

- **操作系统级插件沙箱**：DSH 宿主目前无插件级 OS 沙箱；GIH-DSH 内置的 12 个本地工具坚持纯计算、零 I/O、零动态代码求值，并在组合层强制权限交集，但无法替宿主隔离第三方插件的文件/网络副作用。
- **自然语言角色不等于硬权限隔离**：在 `organization-plan` 与 `dsh-collaboration` 中，若宿主不支持只读沙箱或独立上下文隔离，系统会明确标记为「普通交叉复核」或「无法硬隔离」，不会伪装成独立双盲或硬权限边界。
- **单进程内存态为主的经验与协作状态**：经验库支持序列化导出/导入及版本校验，但未内置跨进程分布式数据库；多进程共享仍依赖 DSH 宿主持久化层。

## 3. 尚未实施或主动暂缓（DEFERRED / CONCEPTUAL）

- **200 条开放能力目录中的外部重型服务实连**：`catalogs/open-capabilities.json`（200 项）与 12 组 MCP 预设保持参考资料与生命周期标注（`reference`），不会伪装为已绑定可调用工具。
- **知识库继续扩充至 500–1000 条**：当前共 **316 项实质不重复条目**（81 篇深度 Markdown + 115 组织形态 + 50 深度增强的原子机制 + 30 DSH 操作 + 40 反模式），坚持宁缺毋滥、禁止同义改写凑数。
- **外部重型编排/可观测后端（Temporal / Graphiti / Mem0 / Langfuse）**：继续排除在启动核心之外，保持轻量零外部服务依赖。

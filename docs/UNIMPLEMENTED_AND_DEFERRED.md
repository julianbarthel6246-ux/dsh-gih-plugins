> 以下为 rc.1 历史资料。当前统计、接入方式和能力边界见 [README](../README.md) 和 [使用指南](USER_GUIDE.md)。

# 未完成、无法验证与暂缓项目清单

本文档遵循诚实工程边界原则，明确列出当前 `3.0.0-rc.1` 中尚未完成、受环境限制无法验证或主动暂缓的事项。

## 1. 受环境限制无法验证（Unverified）
- **真实在线大模型（Paid LLM API）端到端评估**：沙箱环境不持有用户 API Key，因此未执行基于真实线上模型的十大开放挑战观察；`test:headless` 使用离线脚本化 provider 验证宿主接入与工具协议。
- **真实 Windows 物理机回归**：目前全部自动化验证均在 Linux + Node v24.24.0 下执行；Windows 安装器 junction 与 `0xC0000005` 行为依据社区公开讨论记录。

## 2. 尚未实施（Not Implemented）
- **DSH 原生 Web 客户端深度多页插件 UI**：当前提供运行态快照驱动的 `client/inspector.html` 与 `buildInspectorSnapshot(runtime)`，但尚未作为多页面侧栏插件深度接入 DSH Web Client（含交互式历史时间轴回放）。
- **操作系统级插件沙箱**：宿主 `@deepseek-ai/dsh@0.4.0-rc.2` 当前无插件级隔离沙箱；GIH-DSH 在插件层采用权限交集与禁用动态代码求值降险，未内置 `bubblewrap`/Landlock/Seatbelt 或容器运行时。
- **第三方重型工具实连（PDF/OCR/Word/PPT/SQLite/DuckDB/AST/Git 等）**：目前在 `catalogs/open-capabilities.json`（200 项）与 `integrations/mcp/presets/stacks.json`（12 组预设）中登记状态并区分生命周期，尚未逐一内置或实连外部服务验证。

## 3. 主动控制规模或暂缓项（Deferred / Scoped）
- **知识库进一步扩充至 500–1000 条 / 反模式 200–400 条**：当前已扩展至 **306 项实质不重复条目**（81 篇深度 Markdown + 105 组织形态 + 50 原子机制 + 30 DSH 操作 + 40 反模式）。严禁通过同义改写凑数，后续按真实案例与文献核验增量扩充。
- **跨工具原生崩溃看门狗（#16852）**：作为低优先级可选诊断插件暂缓，避免增加正常执行路径开销。
- **外部高重型编排/记忆后端（Temporal / Graphiti / Mem0 / Langfuse）**：明确排除在启动核心外，仅作为可选外部集成参考记录。

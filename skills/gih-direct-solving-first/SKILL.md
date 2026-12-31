---
name: gih-direct-solving-first
description: 权衡直接回答、查资料和调用工具的成本。
whenToUse: 权衡直接回答、查资料和调用工具的成本。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0
---

# 权衡直接回答、查资料和调用工具的成本

- **简单单步问答**（如概念解释、简短换算、无需文件或外部状态）：可以直接作答，无需创建节点或发起多余工具调用。
- **多步骤创作、编码、数据分析、方案评审或需要验证质量的任务**：建议主动先调用 GIH 工具——用 `cap_discover(installedOnly=true)` 核对可用工具，用 `org_knowledge_query` 查阅独立验证与反过早收敛清单，用 `ctx_manage` 记录核心约束与验收项，必要时通过 `org_manage` 启用或组合本地工具，并在关键步骤后用 `exp_record` 沉淀经验。

如果目标取决于文件状态或执行结果，请据真实可用的工具与返回作答，缺少证据时说明限制。

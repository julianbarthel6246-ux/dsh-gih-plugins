---
id: hierarchical-vs-flat-agent-topology
title: 层级与扁平智能体拓扑权衡
type: pattern
disciplines:
  - ai-computer-science
alt_labels:
  - 多智能体拓扑
  - 中心化与去中心化编排
  - Hierarchical vs Flat Agent Topology
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.subagent.spawn
  - agent.team.board
  - task.workflow.dag
evidence_grade: high
---

## 核心思想
扁平并行拓扑（1 个协调者 + N 个独立执行者）通信链路最短、信息损耗最小；深层多级树状拓扑可拆分超大规模任务，但每增加一层都会放大目标漂移、摘要失真与调试难度。

## 适用条件
- 2-5 个独立子任务优先使用单层扁平并行。
- 仅在子任务本身仍是跨多工具的复杂长程工程时，才考虑 2-3 层受限层级。

## 反适用条件与何时不组织
- 强顺序依赖任务（强行并行反而等待或产生冲突）。
- 递归深度失控、缺乏明确停止边界的开放发散任务。

## 已知失败模式与成本
- 传话失真（Telephone Game）：顶层目标经三层摘要后严重走样。
- 扇出爆炸导致并发配额与预算瞬间耗尽。

## AI 环境适配要点
优先 1 层并行扇出（深度上限默认 <= 3），用结构化简报向子节点传递完整原始约束，由顶层统一综合与核验。

## 参考来源
- Wooldridge, M. (2009). An Introduction to MultiAgent Systems (2nd ed.). Wiley.

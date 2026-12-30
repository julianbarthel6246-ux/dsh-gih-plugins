---
id: conways-law-coordination-overhead
title: 康威定律与协调税
type: principle
disciplines:
  - organization-management
alt_labels:
  - 通信结构同构
  - 协作开销
  - Conway's Law & Coordination Tax
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.team.board
  - task.workflow.dag
  - env.meter.token
evidence_grade: high
---

## 核心思想
组织产出的系统结构往往映射该组织自身的沟通拓扑。拆得越细、层级越多，跨边界沟通路径与协调税就呈非线性增长，并最终刻进产出的架构缝隙中。

## 适用条件
- 规划多智能体拓扑时，先定义目标产物的理想模块边界再映射分工（逆康威策略）。
- 诊断多智能体产出割裂或响应缓慢的原因。

## 反适用条件与何时不组织
- 单个强模型就能端到端消化的紧凑任务（切分角色只会人为制造沟通缝隙）。
- 需要高度统一语气的短篇创作或紧耦合核心算法。

## 已知失败模式与成本
- 按人类职衔机械拆分导致同一内容被反复改写、风格割裂。
- 协调与摘要传递消耗的 Token 超过直接求解本身。

## AI 环境适配要点
按“可独立验证的产物边界”而非模糊职能切分；协调开销过高时优先合并回单一上下文。

## 参考来源
- Conway, M. E. (1968). How Do Committees Invent? Datamation, 14(4), 28-31.

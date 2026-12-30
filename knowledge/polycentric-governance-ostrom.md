---
id: polycentric-governance-ostrom
title: 多中心治理
type: pattern
disciplines:
  - governance-institutions
alt_labels:
  - 嵌套自治
  - 共享资源治理
  - Polycentric Governance
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.team.board
  - mcp.client.core
evidence_grade: high
---

## 核心思想
面对跨尺度共享资源问题，不必强求单一中央巨型控制器；多个局部自治但遵守清晰边界契约与冲突仲裁机制的中心往往更具适应性与弹性。

## 适用条件
- 多子系统或多插件共享有限全局资源（工作区、知识库、API 配额）。
- 局部领域差异大，一刀切规则容易失灵。

## 反适用条件与何时不组织
- 规模很小、单一主体可直接掌控的小型任务。

## 已知失败模式与成本
- 自治域边界模糊引发互相覆盖或无人负责。

## AI 环境适配要点
利用 DSH 的 Cordis Scope 隔离不同子智能体与能力域，仅在共享状态层约定轻量写入规则。

## 参考来源
- Ostrom, E. (1990). Governing the Commons. Cambridge University Press.
- Ostrom, E. (2010). Polycentric systems for coping with collective action. Global Environmental Change, 20(4).

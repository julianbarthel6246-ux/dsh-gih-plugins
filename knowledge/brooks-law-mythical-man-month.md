---
id: brooks-law-mythical-man-month
title: 布鲁克斯定律：增加人手为何反而变慢
type: principle
disciplines:
  - organization-management
alt_labels:
  - 人月神话与沟通开销爆炸
  - Brooks Law
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.pattern.fanout
  - agent.team.board
evidence_grade: high
---

## 核心思想
向高度耦合的任务追加执行者，短期内会因上下文同步与 O(n²) 沟通路径激增而进一步拖慢进度。

## 适用条件
- 评估任务是否真正可并行拆分，以及确定并发上限。

## 反适用条件与何时不组织
- 高度正交、无共享状态的批处理子任务（追加执行单元可近似线性提速）。

## 已知失败模式与成本
- 协调者被同步开销淹没，反而拉长关键路径。

## AI 环境适配要点
仅对边界正交、输入自包含的子任务并行扇出；强耦合任务优先精简范围而非加派子智能体。

## 参考来源
- Brooks, F. P. (1975). The Mythical Man-Month.
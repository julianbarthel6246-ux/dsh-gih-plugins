---
id: condorcet-jury-diversity-limits
title: 孔多塞陪审团定理与同质投票陷阱
type: principle
disciplines:
  - governance-institutions
alt_labels:
  - Condorcet Jury Theorem
  - Diversity Prediction Theorem
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.pattern.cross_verify
  - llm.route.pi_ai
evidence_grade: high
---

## 核心思想
只有当投票者判断正确率大于 0.5 且彼此独立时，多数决才能提高准确率；若共享同一偏差与信息源，增加人数只会放大共同错误。

## 适用条件
- 评估多模型或多路径投票聚合是否真正有效。

## 反适用条件与何时不组织
- 所有投票者共享同一模型、同一草稿上下文且无独立工具验证时，投票无益。

## 已知失败模式与成本
- 伪独立共识制造虚假高置信度，同时成倍浪费算力。

## AI 环境适配要点
优先采用异构验证手段（如模型推理 + 确定性代码/测试校验），而非让同源模型多次复读投票。

## 参考来源
- Condorcet, M. de (1785). Essai sur l application de l analyse a la probabilite des decisions.
- Page, S. E. (2007). The Difference.
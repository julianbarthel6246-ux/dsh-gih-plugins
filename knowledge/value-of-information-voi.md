---
id: value-of-information-voi
title: 信息价值 VoI：何时值得继续检索
type: principle
disciplines:
  - economics-operations-research
alt_labels:
  - Value of Information
  - EVPI / EVSI
status: verified
license_basis: original-synthesis
related_capabilities:
  - info.search.brave
  - info.search.tavily
evidence_grade: high
---

## 核心思想
信息只有在可能改变最终决策并提升预期收益时才具价值；若继续检索的预期收益低于时间与上下文成本，即应停止检索。

## 适用条件
- 决定检索广度、深度或是否需要再读取更多文档的停止判据。

## 反适用条件与何时不组织
- 若无论查出什么都不改变当前行动（VoI = 0），不应继续扩检。

## 已知失败模式与成本
- 分析瘫痪：不断收集边际收益趋零的冗余信息挤占上下文。

## AI 环境适配要点
每次扩检前先问“哪项未知事实会反转当前结论？”，优先查询高信息增益、可证伪假设的关键源。

## 参考来源
- Howard, R. A. (1966). Information Value Theory.
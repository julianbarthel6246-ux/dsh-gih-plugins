---
id: redundancy-degeneracy-resilience
title: 冗余与简并弹性
type: principle
disciplines:
  - biology-complex-systems
alt_labels:
  - 异构替代路径
  - 系统韧性
  - Redundancy & Degeneracy
status: verified
license_basis: original-synthesis
related_capabilities:
  - info.search.brave
  - info.fetch.web
  - core.browser.playwright
evidence_grade: high
---

## 核心思想
纯“冗余”是相同组件的重复备份，而生物系统的“简并性（Degeneracy）”指结构不同的多种组件在特定条件下可完成相似功能，从而在单点失效或环境突变时具备更强韧性。

## 适用条件
- 外部工具或数据源容易限流、改版或不可用（如网页抓取被拦截时切换 Playwright，或 arXiv 缺全文时转 Semantic Scholar）。

## 反适用条件与何时不组织
- 稳定确定、零外部依赖的本地基础操作（同时维护多条路径徒增复杂度）。

## 已知失败模式与成本
- 同时并行跑多条替代路径造成不必要成本；未明确主备切换条件。

## AI 环境适配要点
在能力目录中显式维护 alternatives 字段，主路径失败时按需切换异构替代能力，而非盲目重复调用同一失效工具。

## 参考来源
- Edelman, G. M., & Gally, J. A. (2001). Degeneracy and complexity in biological systems. PNAS, 98(24), 13763-13768.

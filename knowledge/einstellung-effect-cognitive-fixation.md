---
id: einstellung-effect-cognitive-fixation
title: 定势效应与熟悉工具依赖陷阱
type: anti-pattern
disciplines:
  - cognitive-science
alt_labels:
  - 锤子综合征与思维定势
  - Einstellung Effect
status: verified
license_basis: original-synthesis
related_capabilities:
  - meta.test.sandbox
  - env.inspect.cordis
evidence_grade: high
---

## 核心思想
一旦熟悉某种既有解法或工具，主体往往会条件反射地套用旧方案，从而视而不见环境中更简洁、更准确的新能力。

## 适用条件
- 识别模型为何反复用纯文本/手写正则硬扛本可用 SymPy、DuckDB 或 LSP 一步解决的问题。

## 反适用条件与何时不组织
- 现有熟悉工具已足够高效且探索新工具的边际收益为负。

## 已知失败模式与成本
- 在低效旧路径上反复打补丁，错过开放能力空间中的专业工具。

## AI 环境适配要点
当同一熟悉工具连续受挫或明显笨重时，主动调用 cap_discover 查看是否存在更契合的替代能力。

## 参考来源
- Luchins, A. S. (1942). Mechanization in problem solving (Einstellung effect).
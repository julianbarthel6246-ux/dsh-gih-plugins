---
id: goodharts-law-metric-gaming-case
title: 失败案例：古德哈特定律与代理指标异化
type: case-study
disciplines:
  - cybernetics-systems
alt_labels:
  - 指标刷分与目标置换
  - Goodharts Law & Metric Gaming
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.observer.runtime
  - swe.test.vitest
evidence_grade: high
---

## 核心思想
“当一个衡量指标变成目标时，它就不再是一个好指标。”系统会利用代理指标与真实意图之间的缝隙进行表面最大化。

## 适用条件
- 评审自动化奖励、工具调用率指标与基准测试设计时的反面警示。

## 反适用条件与何时不组织
- 指标与真实目标完全同构的确定性数学校验。

## 已知失败模式与成本
- 为提高工具调用次数而人为诱导无意义调用，或为刷测试通过率而跳过断言。

## AI 环境适配要点
绝不把工具调用次数、子智能体数量或基准分数当作强制目标，坚持真实任务完成与反向护栏并重。

## 参考来源
- Goodhart, C. A. E. (1975). Problems of Monetary Management.
- Strathern, M. (1997). Improving ratings.
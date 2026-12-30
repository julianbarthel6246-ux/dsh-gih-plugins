---
id: bayesian-evidence-updating
title: 贝叶斯证据更新与先验校准
type: pattern
disciplines:
  - scientific-method
  - cognitive-science
alt_labels:
  - Bayesian Updating
  - 似然比证据修正
  - Prior and Posterior Calibration
status: verified
license_basis: original-synthesis
related_capabilities:
  - math.python.scipy
  - data.stat.statsmodels
  - agent.pattern.cross_verify
evidence_grade: high
---

## 核心思想
面对不确定性，理性判断不是非黑即白地“信或疑”，而是从**先验基准率（Base Rate）**出发，每获得一条新证据，就依据该证据在各竞争假设下的**似然比（Likelihood Ratio）**平滑更新为后验信念。非同寻常的主张需要极高鉴别力的独立证据，而不能因单条生动但低特异度的线索就剧烈摆动。

## 适用条件
- 诊断复杂故障根因（例如“是网络抖动、缓存脏数据还是代码逻辑 bug？”），随着日志与实验结果陆续返回，动态重排排查优先级。
- 评估相互冲突的多源情报或文献时，按来源可靠性与独立性赋予差异化证据权重。

## 反适用条件与何时不组织
- **确定性布尔逻辑事实**：当直接读到了源码某行的硬错误或官方工具返回的精确退出码时，无需用主观先验概率去稀释确凿事实。
- **伪精确数字游戏**：在完全缺乏可靠统计基准率的情况下，硬编“先验 0.37、似然比 2.41”并算出“后验 0.586”只会制造虚假精确；此时只需定性区分“强/中/弱”证据方向即可。

## 已知失败模式与成本
- **忽视基准率（Base Rate Neglect）**：过度关注生动但常见的表面症状，忽略某种故障本身极罕见或极普遍的背景概率。
- **重复计算同源证据（Double Counting）**：把 5 篇互相转引同一篇博客的二手文章当成 5 次独立贝叶斯更新，导致置信度虚高至近乎 100%。

## AI 环境适配要点
- 显式分离“**先验/已知背景**”与“**本次新获得的独立证据**”，并在发现某条新证据与原有判断剧烈矛盾时，先核查新证据本身的独立性与可靠性，而非盲目全盘推翻或死守旧结论。
- 涉及真正数值型概率推断时，直接调用 Python 脚本计算，避免 LLM 心算贝叶斯公式出错。

## 参考来源
- Jaynes, E. T. (2003). *Probability Theory: The Logic of Science*. Cambridge University Press.
- Tversky, A., & Kahneman, D. (1974). Judgment under Uncertainty: Heuristics and Biases. *Science*, 185(4157), 1124–1131.

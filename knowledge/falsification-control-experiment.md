---
id: falsification-control-experiment
title: 证伪与对照实验
type: principle
disciplines:
  - scientific-method
alt_labels:
  - 可证伪性
  - 对照试验
  - Falsification & Controlled Testing
status: verified
license_basis: original-synthesis
related_capabilities:
  - core.shell.bash
  - math.python.scipy
  - swe.lsp.diagnostics
evidence_grade: high
---

## 核心思想
确认一个假设很难，但设计能推翻它的测试往往更高效。通过设置基线对照组与单一变量扰动，区分真实因果改进与巧合噪声，并优先寻找最可能证伪当前方案的边界条件。

## 适用条件
- 根因定位、算法或提示词优化、架构选型对比。
- 复杂系统中多因素耦合，需要剥离真实影响因子。

## 反适用条件与何时不组织
- 规格完全明确的常规实现任务。
- 紧急故障止血期应先恢复服务，再事后对照复盘。

## 已知失败模式与成本
- 确认偏误：只设计顺风路径测试，回避边缘反例。
- 混杂变量：同时改动多个因素导致结果无法归因。

## AI 环境适配要点
修改前先固化最小基线指标；为每个关键假设构造对抗性反例测试；保留改动前后 diff 与真实执行输出供对照。

## 参考来源
- Popper, K. (1959 [1934]). The Logic of Scientific Discovery. Hutchinson & Co.

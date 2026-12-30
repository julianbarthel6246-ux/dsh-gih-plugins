---
id: ablation-sensitivity-analysis
title: 消融实验与敏感性分析
type: pattern
disciplines:
  - scientific-method
alt_labels:
  - 控制变量剥离与参数扰动
  - Ablation & Sensitivity Analysis
status: verified
license_basis: original-synthesis
related_capabilities:
  - math.python.scipy
  - swe.test.pytest
  - data.stat.statsmodels
evidence_grade: high
---

## 核心思想
面对复杂系统或复合方案，通过逐项移除或替换单个组件（消融）及扰动关键假设参数（敏感性），定位真正驱动结果的因果要素并量化鲁棒性。

## 适用条件
- 多模块系统调优、复杂工作流归因争议或成本瘦身。
- 需要说明结论对哪些假设最脆弱。

## 反适用条件与何时不组织
- 一次性简单任务或强非线性耦合无法解耦单点移除的场景。

## 已知失败模式与成本
- 组合爆炸导致算力与时间耗尽；单因子稳定但多因子同时偏移时失效。

## AI 环境适配要点
调优工具链或提示词时每次仅变动单一因素并固定测试样本，避免同时改多项导致无法归因。

## 参考来源
- Saltelli, A. et al. (2008). Global Sensitivity Analysis: The Primer.
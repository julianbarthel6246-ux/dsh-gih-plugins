---
id: replication-crisis-p-hacking-case
title: 失败案例：可重复性危机与过度拟合挑选结果
type: case-study
disciplines:
  - scientific-method
alt_labels:
  - P-Hacking 与报喜不报忧
  - Replication Crisis & Cherry-Picking
status: verified
license_basis: original-synthesis
related_capabilities:
  - data.stat.statsmodels
  - math.stat.bootstrap
evidence_grade: high
---

## 核心思想
当研究者在未预注册假设的情况下反复切片数据并仅汇报“显著”结果时，噪声会被包装成规律，导致结论在独立复现中崩塌。

## 适用条件
- 用作警示案例，复盘评估机制、A/B 测试与演示文化中的自欺风险。

## 反适用条件与何时不组织
- 探索性数据分析（EDA）允许自由发掘假设，但不得将探索观察直接包装为已验证结论。

## 已知失败模式与成本
- 假阳性泛滥、资源误投入与幸存者偏差（只展示成功的 1 次而隐藏失败的 9 次）。

## AI 环境适配要点
明确区分“单次探索观察”与“可复现验证结论”，严禁为证明某种组织方式更强而挑选有利案例。

## 参考来源
- Ioannidis, J. P. A. (2005). Why Most Published Research Findings Are False (PLoS Medicine).
- Simmons, J. P. et al. (2011). False-Positive Psychology.
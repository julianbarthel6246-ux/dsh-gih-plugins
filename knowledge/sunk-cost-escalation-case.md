---
id: sunk-cost-escalation-case
title: 失败案例：沉没成本效应与失败路径加码
type: case-study
disciplines:
  - economics-operations-research
alt_labels:
  - Sunk Cost Fallacy
  - Escalation of Commitment
status: verified
license_basis: original-synthesis
related_capabilities:
  - ctx.branch.session
  - task.workflow.dag
evidence_grade: high
---

## 核心思想
决策者常因已在某条路径投入大量历史成本，在明知前景恶化时仍继续加码，违背边际决策只应面向未来收益与成本的原则。

## 适用条件
- 复盘多轮调试、工具重试或复杂探索中的死循环加码现象。

## 反适用条件与何时不组织
- 前期投入高但边际进展明确为正的常规攻坚任务。

## 已知失败模式与成本
- 历史失败日志越长，模型越倾向在其上不断打补丁而非果断回退换路。

## AI 环境适配要点
同一路径连续失败 2–3 次即考虑使用拓扑快照回滚或新建分支，甩开历史包袱重新评估未来边际收益。

## 参考来源
- Staw, B. M. (1976). Knee-deep in the big muddy.
- Arkes, H. R., & Blumer, C. (1985). The psychology of sunk cost.
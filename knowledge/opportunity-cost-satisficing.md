---
id: opportunity-cost-satisficing
title: 机会成本与满意解（何时停止优化）
type: principle
disciplines:
  - economics-operations-research
alt_labels:
  - 有限理性
  - 停止优化阈值
  - Opportunity Cost & Satisficing
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.meter.token
  - task.workflow.dag
evidence_grade: high
---

## 核心思想
在算力、时间与信息受限的环境中，追求理论全局最优往往得不偿失。每多投入一轮搜索都有机会成本；设定清晰合格阈值，达到满意解即果断停止。

## 适用条件
- 预算或时延敏感的任务、大规模候选筛选、进入边际收益递减区的后期精修。

## 反适用条件与何时不组织
- 零容忍正确性硬约束任务（如加密、财务核算、核心安全校验）。

## 已知失败模式与成本
- 完美主义陷阱：为最后 2% 提升耗尽 80% 预算。
- 阈值过低导致敷衍产出与返工。

## AI 环境适配要点
结合当前步数/Token 预算与验收门槛，边际收益连续显著下降时主动收束交付。

## 参考来源
- Simon, H. A. (1955). A Behavioral Model of Rational Choice. Quarterly Journal of Economics, 69(1), 99-118.

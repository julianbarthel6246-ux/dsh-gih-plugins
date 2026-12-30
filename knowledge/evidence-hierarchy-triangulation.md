---
id: evidence-hierarchy-triangulation
title: 证据分级与三角互证
type: principle
disciplines:
  - scientific-method
alt_labels:
  - 证据金字塔与交叉验证
  - Triangulation & Evidence Grading
status: verified
license_basis: original-synthesis
related_capabilities:
  - info.search.brave
  - info.search.exa
  - core.shell.bash
evidence_grade: high
---

## 核心思想
不同来源的证据可靠性不等价，应按方法论强度分级（一手实验、真实代码执行与原始记录优于二手综述与口头转述），并通过多源、多方法的三角互证降低单一来源的偏差与盲区。

## 适用条件
- 高风险决策、跨源信息冲突或事实核查任务。
- 单一数据源存在激励偏差、采样偏差或时效滞后风险。

## 反适用条件与何时不组织
- 低成本可逆探索、纯头脑风暴，或唯一权威真值源已直接可查时，无需强行多源互证。

## 已知失败模式与成本
- 伪互证：多个来源看似独立，实则引用同一原始错误（信息级联）。
- 机械迷信层级而忽视最新一手反例。

## AI 环境适配要点
明确区分工具直出数据、检索摘要与模型参数记忆；对关键数字和状态要求至少两条独立证据路径（如文档 + 实时运行验证）。

## 参考来源
- Denzin, N. K. (1978). The Research Act.
- Guyatt, G. H. et al. (2008). GRADE Evidence Grading Framework (BMJ).
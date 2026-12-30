---
id: separation-of-powers-audit
title: 权责分离与独立审计
type: pattern
disciplines:
  - governance-institutions
alt_labels:
  - 制衡机制
  - 代理风险治理
  - Separation of Powers & Independent Audit
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.inspect.cordis
  - agent.subagent.spawn
evidence_grade: high
---

## 核心思想
当决策、执行与监督集中于同一主体时，自利偏差与越权风险必然放大。将提议/执行权与高危审批/审计权分离，可在不窒息日常探索的前提下守住关键边界。

## 适用条件
- 涉及外部不可逆副作用的操作（对外发信、生产库修改、持久化安装高权插件）。

## 反适用条件与何时不组织
- 只读查询、沙盒内可逆探索与本地纯计算（过度审批会扼杀探索效率）。

## 已知失败模式与成本
- 橡皮图章流于形式；或过度官僚化使低风险操作处处受阻。

## AI 环境适配要点
把“探索与临时计算”放宽在沙盒内自由运行，仅在跨越持久化/对外边界时触发清晰授权与审计。

## 参考来源
- Jensen, M. C., & Meckling, W. H. (1976). Theory of the firm: Managerial behavior, agency costs and ownership structure. JFE, 3(4).

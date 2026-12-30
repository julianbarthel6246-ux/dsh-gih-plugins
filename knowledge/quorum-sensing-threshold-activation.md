---
id: quorum-sensing-threshold-activation
title: 群体感应与阈值协同触发
type: pattern
disciplines:
  - biology-complex-systems
  - governance-institutions
alt_labels:
  - Quorum Sensing
  - 信号分子阈值激活
  - Threshold Collective Action
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.pattern.cross_verify
  - agent.pattern.fanout
  - env.observer.runtime
evidence_grade: high
---

## 核心思想
细菌在低密度时各自沉默，只有当周围同类分泌的自诱导信号分子浓度跨过**法定阈值（Quorum）**时，整个群体才会同步切换至协同攻击、发光或形成生物膜的状态。这是一种无需中心指挥官的“证据累积 → 阈值触发”机制：既避免了单个节点因噪声过早误动，又确保在信号足够强时能果断集体行动。

## 适用条件
- 多源异常检测与告警收敛：单个探针报错可能是偶发抖动，只有当多个独立维度/子智能体均报告同一缺陷并达到阈值时，才触发昂贵的全局回滚或升级人类介入。
- 多智能体并行验证后，按独立票数阈值决定是否直接采纳结论或进入人工仲裁。

## 反适用条件与何时不组织
- **绝对硬约束与单点红线故障**：例如明确的安全密钥泄漏、致命编译错误或确凿的权限越界。此类信号只需要 **1 个**可靠证据即可立即阻断，绝不能等“凑够 quorum”才响应。
- **样本高度同源（虚假 Quorum）**：若 5 个投票者读的是同一份错误摘要或同一底层幻觉，高浓度信号只是回音室放大，而非真正的群体感应。

## 已知失败模式与成本
- **阈值过高导致失明**：严重但罕见的边缘漏洞永远凑不够多数票，被常规共识淹没。
- **阈值过低导致惊群效应（Thundering Herd）**：偶发噪声触发全系统频繁切换模式与昂贵的应急重跑。

## AI 环境适配要点
- 仅对**来源相互独立、模型/视角具多样性**的信号计入法定人数，防止同源复制票数虚高。
- 实施分级阈值：低风险风格建议采用高共识阈值；高风险安全/正确性断言采用“一票否决（1-of-N）”加确定性工具复核。

## 参考来源
- Miller, M. B., & Bassler, B. L. (2001). Quorum Sensing in Bacteria. *Annual Review of Microbiology*, 55, 165–199.

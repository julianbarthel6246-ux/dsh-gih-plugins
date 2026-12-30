---
id: feedforward-predictive-control
title: 前馈控制与前瞻预警
type: pattern
disciplines:
  - cybernetics-systems
alt_labels:
  - 前瞻补偿与提前纠偏
  - Feedforward Control
status: verified
license_basis: original-synthesis
related_capabilities:
  - ctx.memory.working
  - env.meter.token
evidence_grade: high
---

## 核心思想
不同于偏差发生后再纠偏的反馈控制，前馈控制通过提前监测前置指标（上下文压力、权限缺口、依赖状态），在损害显现前主动调整策略与缓冲。

## 适用条件
- 存在显著滞后延迟或高返工代价的长程任务。

## 反适用条件与何时不组织
- 反馈极快、试错成本近零且前置预测误差极高的纯探索场景。

## 已知失败模式与成本
- 前置预测失准引发过度矫正，或只靠前馈而取消事后反馈核验。

## AI 环境适配要点
采用“前馈 + 反馈”双闭环：执行前检查能力状态与上下文余量，执行后以真实结果校准。

## 参考来源
- Åström, K. J., & Murray, R. M. (2008). Feedback Systems.
---
id: subsidiarity-local-autonomy
title: 辅助性原则：决策尽量下沉到最接近现场的层级
type: principle
disciplines:
  - governance-institutions
alt_labels:
  - Principle of Subsidiarity
  - Local Autonomy
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.subagent.spawn
  - agent.team.board
evidence_grade: high
---

## 核心思想
凡是最接近现场信息的底层单元能够有效解决的问题，不应上收至高层处理；高层仅承担跨单元协调与共享边界维护。

## 适用条件
- 子任务细节高度局部化（如单模块代码修复、特定数据源检索）。

## 反适用条件与何时不组织
- 涉及全局不可逆外部副作用或跨子任务强一致冲突时必须上收裁决。

## 已知失败模式与成本
- 微观管理瓶颈导致顶层过载，或过度下放导致风格与接口碎片化。

## AI 环境适配要点
允许子智能体就地处理局部纠错，仅在越出授权边界或遇到跨模块冲突时上报。

## 参考来源
- Hayek, F. A. (1945). The Use of Knowledge in Society.
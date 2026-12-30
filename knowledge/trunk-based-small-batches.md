---
id: trunk-based-small-batches
title: 小批量迭代与快速反馈
type: pattern
disciplines:
  - software-engineering
alt_labels:
  - 主干开发与持续集成
  - Trunk-Based Development & Small Batches
status: verified
license_basis: original-synthesis
related_capabilities:
  - swe.git.mcp
  - swe.test.vitest
evidence_grade: high
---

## 核心思想
将变更切分为可独立验证的小批量并高频集成，通过自动化检查与快速反馈把缺陷定位成本压到最低。

## 适用条件
- 持续演进的代码库或多主体并行修改同一工程。

## 反适用条件与何时不组织
- 缺乏最基本测试/回滚手段时强推高频合入易引发主干破坏。

## 已知失败模式与成本
- 伪小批量（拆分但强耦合）或每次微小提交都卡在重型人工审批。

## AI 环境适配要点
按原子任务分步修改并每步跑测试，避免一次性大改数百行且混合重构与新特性。

## 参考来源
- Forsgren, N., Humble, J., & Kim, G. (2018). Accelerate.
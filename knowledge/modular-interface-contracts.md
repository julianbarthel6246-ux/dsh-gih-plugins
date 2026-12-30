---
id: modular-interface-contracts
title: 模块化与接口契约
type: pattern
disciplines:
  - software-engineering
alt_labels:
  - 信息隐藏
  - 契约式边界
  - Modular Interface Contracts
status: verified
license_basis: original-synthesis
related_capabilities:
  - swe.lsp.diagnostics
  - task.workflow.dag
  - meta.ptc.runtime
evidence_grade: high
---

## 核心思想
将复杂系统拆分为高内聚、低耦合的模块，仅通过显式、稳定的接口契约交互，从而隐藏内部实现细节，使子模块可独立并行演化与替换。

## 适用条件
- 任务可自然切分为 3 个以上边界清晰的并行子任务。
- 跨智能体或跨工具交付需要严格结构化数据传递。

## 反适用条件与何时不组织
- 需求剧烈漂移的早期单次探索原型。
- 单步即可完成的紧凑任务（拆契约反而增加理解与序列化开销）。

## 已知失败模式与成本
- 过早抽象导致频繁破坏性改版。
- 上下游对模糊字段理解不一致导致隐性信息丢失。

## AI 环境适配要点
用 JSON Schema 等机器可校验格式定义跨 Agent 交付物，避免纯自然语言口头交接。

## 参考来源
- Baldwin, C. Y., & Clark, K. B. (2000). Design Rules, Volume 1: The Power of Modularity. MIT Press.
- Simon, H. A. (1962). The Architecture of Complexity. Proc. APS, 106(6).

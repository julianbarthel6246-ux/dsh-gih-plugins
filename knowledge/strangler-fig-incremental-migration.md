---
id: strangler-fig-incremental-migration
title: 绞杀者模式与渐进替换
type: pattern
disciplines:
  - software-engineering
alt_labels:
  - 渐进式重构与影子切换
  - Strangler Fig Migration
status: verified
license_basis: original-synthesis
related_capabilities:
  - swe.lsp.diagnostics
  - core.container.docker
evidence_grade: high
---

## 核心思想
在既有系统外围构建新能力并通过适配路由层逐步接管流量，让新旧系统安全共存直至旧系统退场，避免大爆炸式重写风险。

## 适用条件
- 仍在演进的复杂底座迁移或工具链升级（如基于 DSH 构建扩展而非重写完整 Harness）。

## 反适用条件与何时不组织
- 原系统体量极小、无历史包袱时直接重写更简单。

## 已知失败模式与成本
- 双轨永久化导致长期双倍维护成本。

## AI 环境适配要点
通过防腐适配层（Adapter）渐进接管与扩展宿主能力，设定清晰边界并持续验证兼容性。

## 参考来源
- Fowler, M. (2004). Strangler Fig Application.
- Newman, S. (2019). Monolith to Microservices.
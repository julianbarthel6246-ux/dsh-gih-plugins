---
id: event-sourcing-audit-replay
title: 事件溯源与可重放状态
type: pattern
disciplines:
  - software-engineering
alt_labels:
  - 不可变事件日志
  - Event Sourcing & Replayability
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.observer.runtime
  - mem.experience.dual_layer
evidence_grade: high
---

## 核心思想
不再仅覆盖保存“最新状态”，而是将每次状态变更作为不可变事件追加记录，使系统能够完整审计历史并重放推导任意时刻状态。

## 适用条件
- 长周期协作状态机、需要复盘排障或断点恢复的复杂系统。

## 反适用条件与何时不组织
- 简单临时草稿或高吞吐低价值瞬态数据，过度引入增加存储与认知负担。

## 已知失败模式与成本
- 旧事件 Schema 演进脆弱；缺少投影快照导致读性能退化。

## AI 环境适配要点
将真实工具调用与组织拓扑变更记录为追加式事件流，与可变假设分离保存，支持事后复盘与回滚。

## 参考来源
- Fowler, M. (2005). Event Sourcing.
- Kleppmann, M. (2017). Designing Data-Intensive Applications.
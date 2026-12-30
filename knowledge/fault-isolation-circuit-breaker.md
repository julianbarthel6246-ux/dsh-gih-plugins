---
id: fault-isolation-circuit-breaker
title: 故障隔离与熔断
type: pattern
disciplines:
  - software-engineering
alt_labels:
  - 舱壁隔离
  - 快速失败
  - Fault Isolation & Circuit Breaker
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.meter.token
  - core.shell.bash
  - agent.subagent.spawn
evidence_grade: high
---

## 核心思想
通过隔离故障域并引入熔断机制，在下游工具、模型或子智能体持续失败时迅速止损并切换降级路径，阻止局部故障级联扩散并耗尽全局预算。

## 适用条件
- 依赖不稳定外部 API、易超时工具或易死循环的自治子任务。
- 多步工作流需保障总体时间与 Token 预算上限。

## 反适用条件与何时不组织
- 短周期、纯本地、无外部副作用的确定性计算。
- 强一致性原子事务（半途降级会留脏状态）。

## 已知失败模式与成本
- 阈值过敏感导致正常抖动被误熔断。
- 无退避重试风暴放大成本。

## AI 环境适配要点
为外部能力设置重试上限与超时；失败时返回结构化错误原因交由主模型决定换工具或停止，而非无限重试。

## 参考来源
- Nygard, M. T. (2007). Release It!: Design and Deploy Production-Ready Software. Pragmatic Bookshelf.

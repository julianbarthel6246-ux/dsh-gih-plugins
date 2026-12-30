---
id: tragedy-of-the-commons-shared-budget
title: 失败案例：公地悲剧与共享上下文/配额枯竭
type: case-study
disciplines:
  - economics-operations-research
  - governance-institutions
alt_labels:
  - Tragedy of the Commons
  - 共享预算踩踏
  - Context Commons Exhaustion
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.meter.token
  - ctx.compaction.basic
  - ctx.pruner.tool_result
evidence_grade: high
---

## 核心思想
当多个自治参与者共享同一份有限、非排他但具竞争性的资源池（如公共 API 速率配额、全局主对话上下文窗口、或共享的 Token 总预算）时，每个参与者从自身局部看都有动机多占用一点资源以显得“更详尽”，最终导致公共池迅速枯竭、所有人的任务集体失败。

## 适用条件
- 诊断多个并发子智能体或工具调用同时运行时，为何主会话上下文瞬间被海量原始输出塞爆，或外部 API 触发大规模 HTTP 429 限流。
- 为共享资源池设计硬配额、背压（Backpressure）与摘要回传契约。

## 反适用条件与何时不组织
- **非竞争性资源**：例如只读本地静态文件或高度冗余的纯计算缓存，多个节点同时读取不会彼此耗尽，无需人为设置排他配额。
- **单智能体独享预算**：没有多方争抢时，问题在于单点预算规划，而非公地悲剧。

## 已知失败模式与成本
- **冗长回报挤爆协调者（Verbose Return Flooding）**：5 个子智能体各自把 15,000 Token 的原始网页抓取内容直接贴回主窗口，主协调者瞬间陷入上下文腐化并丢失最初的用户指令。
- **并发 API 踩踏**：各自无约束重试外部搜索接口，放大限流惩罚窗口。

## AI 环境适配要点
- **私有化配额 + 压缩回传**：给每个子智能体设定独立输出上限与工具调用预算；原始大文件写入独立目录，仅向共享主上下文回传结构化结论与引用路径。
- 在底层调度器实现统一的共享速率限制器与指数退避队列，并参照奥斯特罗姆（Ostrom）多中心治理原则建立透明的预算监控与超额熔断规则。

## 参考来源
- Hardin, G. (1968). The Tragedy of the Commons. *Science*, 162(3859), 1243–1248.
- Ostrom, E. (1990). *Governing the Commons*. Cambridge University Press.

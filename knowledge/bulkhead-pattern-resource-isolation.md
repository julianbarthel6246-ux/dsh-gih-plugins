---
id: bulkhead-pattern-resource-isolation
title: 舱壁隔离模式与资源配额切分
type: pattern
disciplines:
  - software-engineering
  - cybernetics-systems
alt_labels:
  - Bulkhead Pattern
  - 故障域隔离
  - Resource Quota Isolation
status: verified
license_basis: original-synthesis
related_capabilities:
  - core.container.docker
  - env.meter.token
  - agent.subagent.spawn
evidence_grade: high
---

## 核心思想
正如远洋船舶将船体分隔为多个水密隔舱一样，舱壁模式将系统的计算资源、上下文预算、并发池和权限边界按任务域或风险等级硬性隔离。即使某个子任务发生无限循环、内存泄漏或外部接口阻塞，故障也被物理限制在单一隔舱内，绝不耗尽全局资源拖垮主流程。

## 适用条件
- 混合运行高确定性核心主干任务与高不确定性探索/实验分支（如边跑主线交付、边派子智能体尝试外部网页爬取）。
- 为不同子智能体分配独立的 Token 上限、工具调用超时、工作目录和权限集。

## 反适用条件与何时不组织
- **极其紧缺资源下的单线程关键任务**：如果总体资源只够完成一件事，人为切出多个小水密舱会导致每个隔舱都因配额过小而饿死（碎片化浪费）。
- **无外部副作用且执行极快的纯计算函数**：过度容器化/沙箱化带来的冷启动延迟大于隔离收益。

## 已知失败模式与成本
- **资源利用率下降**：空闲隔舱的预留预算无法动态救济高负载但合法的关键隔舱，导致“局部饿死而整体闲置”。
- **伪隔离**：看似分了多个子智能体目录，却仍共享同一个全局 API 速率配额、同一个数据库表或同一条未限流的 stdout 管道，一个失控节点照样引发级联雪崩。

## AI 环境适配要点
- 每个并发子智能体必须拥有**独立的对话上下文、独立临时目录、明确的最大步数与超时预算**，并在失败时直接熔断返还已有部分结果。
- 严格区分“只读调研舱”与“写入执行舱”的工具权限，避免调研过程中读入的不可信外部文本诱发写操作污染。

## 参考来源
- Nygard, M. T. (2018). *Release It!* (2nd ed.). Pragmatic Bookshelf.

---
id: crdt-eventual-consistency
title: CRDT 无冲突复制数据类型与最终一致性
type: pattern
disciplines:
  - software-engineering
  - cybernetics-systems
alt_labels:
  - Conflict-free Replicated Data Type
  - 无锁并行合并
  - Eventual Consistency
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.pattern.blackboard
  - agent.pattern.fanout
  - core.fs.workspace
evidence_grade: high
---

## 核心思想
通过将数据状态操作设计为满足**交换律、结合律与幂等律**（半格结构），多个副本可以在不互相加锁、不实时同步的情况下各自独立更新；无论消息到达顺序如何、是否重复投递，最终合并（Merge）结果在数学上保证完全收敛且无冲突。

## 适用条件
- 多智能体高并发扇出（Fan-out）采集事实、汇总清单、打分投票或记录发现日志时，各分支只需“追加集合（G-Set）/ 单调递增计数（G-Counter）/ 带时间戳键值（LWW-Map）”。
- 网络延迟高、协调者不希望为每一次小更新阻塞所有并行工作者。

## 反适用条件与何时不组织
- **需要强一致性与互斥约束的写操作**：例如并发修改同一段代码文件的重叠函数、扣减同一个不可透支的预算账户、或执行唯一的外部发布指令。强行套用 CRDT 只会得到语法可合并但语义荒谬的“拼贴怪物”。
- **单智能体线性任务**：没有并发副本时无需引入 CRDT 合并开销。

## 已知失败模式与成本
- **语义冲突伪装成无冲突**：两个智能体分别向共享配置表写入了彼此矛盾但键名不同的策略，数据结构层面成功合并，业务逻辑却已崩溃。
- **墓碑膨胀（Tombstone Bloat）**：频繁删除/替换状态导致历史元数据只增不减，拖垮上下文窗口。

## AI 环境适配要点
- 将多智能体共享黑板的“研究发现池、URL 去重集、缺陷标签集”设计为天然可合并的只增结构（Append-Only Set），并由各代理独立写入各自命名空间文件，最后做确定性归并。
- 对“强语义一致”对象（如核心源码或最终文档），依然采用单一所有者（Single-Writer）或显式锁/合并审查机制。

## 参考来源
- Shapiro, M., Preguiça, N., Baquero, C., & Zawirski, M. (2011). Conflict-Free Replicated Data Types. *Symposium on Self-Stabilizing Systems (SSS)*, 386–400.

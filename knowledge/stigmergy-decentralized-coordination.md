---
id: stigmergy-decentralized-coordination
title: 间接协作（迹标机制）
type: pattern
disciplines:
  - biology-complex-systems
alt_labels:
  - 环境信号协调
  - 黑板架构
  - Stigmergy
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.team.board
  - core.fs.workspace
  - km.graph.mcp_memory
evidence_grade: medium-high
---

## 核心思想
多个自主主体不必高频点对点直接通信，而是通过修改共享环境（任务看板、文件状态、代码仓库、黑板账本）留下可观测“迹标”，触发其他主体自主接力协作。

## 适用条件
- 异步并行任务、多阶段流水线或松耦合群体探索。
- 点对点消息同步成本过高、上下文窗口受限的场景。

## 反适用条件与何时不组织
- 需要实时紧密协商、强一致锁或即时双向澄清的紧耦合任务。

## 已知失败模式与成本
- 共享环境缺乏结构化约定导致信号混乱、重复认领或竞态覆盖。

## AI 环境适配要点
复用 DSH 的共享任务看板（CAS 认领）或结构化工作区文件作为黑板，让各子智能体读写清晰状态而非转发长对话历史。

## 参考来源
- Grassé, P.-P. (1959). La reconstruction du nid et les coordinations interindividuelles chez Bellicositermes natalensis. Insectes Sociaux, 6, 41-80.
- Heylighen, F. (2016). Stigmergy as a universal coordination mechanism I. Cognitive Systems Research, 38, 4-13.

---
id: cognitive-offloading-external-memory
title: 认知卸载与外部记忆
type: pattern
disciplines:
  - cognitive-science
alt_labels:
  - 外部表征
  - 状态外置
  - Cognitive Offloading & External Memory
status: verified
license_basis: original-synthesis
related_capabilities:
  - mem.local.superlocalmemory
  - km.graph.mcp_memory
  - ctx.compaction.basic
evidence_grade: high
---

## 核心思想
将工作记忆中易丢失、高负荷的中间状态、约束与事实转移到外部持久载体（文件、账本、图谱），仅在需要时按需检索载入，从而降低内部负载并提升跨步一致性。

## 适用条件
- 跨多轮、多会话或长周期项目，单次上下文窗口难以无损容纳全部细节。
- 多子智能体需要共享同一份权威状态源。

## 反适用条件与何时不组织
- 信息量远小于工作窗口的即时问答（读写外存徒增延迟）。
- 无需持久化的瞬态推理草稿。

## 已知失败模式与成本
- 垃圾场化：无筛选写入导致检索信噪比暴跌。
- 过时记忆未更新，误导后续决策。

## AI 环境适配要点
区分热上下文、结构化状态账本与冷轨迹归档；为外部记忆附带时间戳与证据来源指针。

## 参考来源
- Risko, E. F., & Gilbert, S. J. (2016). Cognitive Offloading. Trends in Cognitive Sciences, 20(9), 676-688.

---
id: two-pizza-team-communication-n2
title: 双披萨团队与 n(n-1)/2 沟通复杂度上限
type: pattern
disciplines:
  - organization-management
alt_labels:
  - Two-Pizza Team
  - 沟通边数爆炸
  - Team Size Communication Scaling
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.team.board
  - agent.subagent.spawn
  - env.meter.token
evidence_grade: medium-high
---

## 核心思想
一个全互联团队的双向沟通边数随节点数 $n$ 呈二次方增长：$E = n(n-1)/2$。当 $n=4$ 时只有 6 条沟通边；$n=8$ 时跃升至 28 条；$n=15$ 时高达 105 条。亚马逊提出的“双披萨团队”原则（通常 5–8 人，或 3–6 个对等智能体）本质上是用小规模、端到端自治单元配合标准化接口来截断 $O(n^2)$ 沟通爆炸。

## 适用条件
- 需要高频协同、快速迭代的跨职能工作组或多智能体协作舱（Pod）。
- 当全员群聊或共享黑板的上下文信噪比急剧下降，协调耗时超过实际产出时，将大团队拆分为多个边界清晰的自治小组。

## 反适用条件与何时不组织
- **高扇出、零横向依赖的并行任务**：例如同时抓取 30 个独立网页或跑 20 个单元测试分片。此类任务遵循星型拓扑（仅 $O(n)$ 边），每个子智能体只向汇总者汇报，完全不受 $O(n^2)$ 制约，不应人为限制在 6–8 个。
- **简单单点任务**：只有 1 个执行者即可完成时，不要为了凑出“标准双披萨小组”而无故引入角色分工。
- **强全局一致性需求**：若拆出的两个小组必须每分钟对齐内部状态，拆小只会把队内沟通变成更昂贵的跨队协调。

## 已知失败模式与成本
- **群体规模膨胀导致的社会惰性（Ringelmann Effect）**：在多智能体群聊中表现为后发言者不断复读、附和前发言者，信息熵迅速趋零。
- **接口官僚化**：强行拆分后各小组之间缺乏清晰契约，引发反复的澄清往返与版本漂移。

## AI 环境适配要点
- 对等讨论型群聊（All-to-All）严格控制在 3–5 个角色以内，并设定明确轮次上限。
- 规模超过 6 个执行节点时，强制切换为“星型汇报 + 异步制品交接”或“树状分层汇总”拓扑，避免全量广播上下文。

## 参考来源
- Brooks, F. P. (1975). *The Mythical Man-Month*. Addison-Wesley.
- Bryar, C., & Carr, B. (2021). *Working Backwards: Insights, Stories, and Secrets from Inside Amazon*. St. Martin's Press.

---
id: mycorrhizal-resource-sharing-networks
title: 菌根网络与跨节点资源再分配
type: pattern
disciplines:
  - biology-complex-systems
  - economics-operations-research
alt_labels:
  - Mycorrhizal Networks
  - Wood Wide Web
  - 分布式互助与信号共享
status: verified
license_basis: original-synthesis
related_capabilities:
  - mem.experience.dual_layer
  - km.graph.mcp_memory
  - agent.pattern.blackboard
evidence_grade: medium
---

## 核心思想
森林中的植物通过地下菌根真菌网络相互连接，能够在阳光充足的成熟节点与阴凉受阻的幼苗之间进行营养物质交换与病虫害预警信号传递。该模式的本质不是盲目平均主义，而是**基于双向互惠与生态网络韧性的跨边界资源/情报共享**。

## 适用条件
- 跨任务、跨会话共享可复用的“养分”（已验证的代码片段、工具踩坑经验、结构化事实缓存与失败预警）。
- 在多分支探索中，让早期遇到高频死胡同（如限流、付费墙）的分支向其他正在并发执行的分支实时输送避坑信号。

## 反适用条件与何时不组织
- **高噪声未验证内容的无筛选共享**：若把未经核实的猜测也当成“养分”灌入共享知识网络，会迅速导致整片森林被共同幻觉或错误模式污染。
- **跨敏感域或隔离安全边界**：绝不能让不同租户、隐私级或权限舱的记忆库无边界互通。
- **生态学过度拟人化警示**：真实菌根网络研究近年也指出“纯利他”叙事常被夸大，节点间存在竞争与寄生风险；组织设计中同样必须防止低质量节点搭便车稀释共享库。

## 已知失败模式与成本
- **真菌腐败（Knowledge Rot）**：共享经验库缺乏过期淘汰与证据分级机制，陈旧的 API 用法持续毒害新任务。
- **维护成本高于复用收益**：为一次性任务建立庞大跨节点知识图谱，反而增加检索与清洗负担。

## AI 环境适配要点
- 只向跨会话共享层沉淀**经过外部验证的高信噪比经验**，并标注来源、适用日期与证据等级。
- 定期修剪或降权长期未被验证/触发失效的共享节点，保持网络代谢健康。

## 参考来源
- Simard, S. W. et al. (1997). Net transfer of carbon between ectomycorrhizal tree species in the field. *Nature*, 388, 579–582.
- Karst, J., Jones, M. D., & Hoeksema, J. D. (2023). Positive citation bias and overinterpreted results lead to misinformation on common mycorrhizal networks in forests. *Nature Ecology & Evolution*, 7, 501–511.

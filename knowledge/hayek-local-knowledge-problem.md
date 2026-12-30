---
id: hayek-local-knowledge-problem
title: 哈耶克地方性知识与中央计划瓶颈
type: principle
disciplines:
  - economics-operations-research
  - organization-management
alt_labels:
  - The Use of Knowledge in Society
  - Hayek Local Knowledge Problem
  - 隐性上下文不可全量集中
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.subagent.spawn
  - info.search.exa
  - ctx.memory.working
evidence_grade: high
---

## 核心思想
决策所需的大量关键知识并非静态、标准化的数据，而是分散在各个一线节点、高度依赖特定时空情境的**地方性知识（Local Knowledge）**。将所有局部细节无损汇总到单一中央大脑的成本高到不可行——因此，合理组织应将决策权下放给最接近局部上下文的单元，同时用简洁的“价格/信号”机制协调跨边界依赖。

## 适用条件
- 大型代码库、海量文档集或跨系统调研任务：中央协调者无法也不应把所有文件内容全部塞进自己的上下文窗口再事无巨细地写微操指令。
- 允许前线子智能体根据实际看到的工具输出和网页报错自主决定下一步检索词或局部修补策略。

## 反适用条件与何时不组织
- **任务规模小到所有相关事实都能放进单个干净上下文**：此时根本不存在“信息分散瓶颈”，直接让单一强模型拥有全量全局视野来做决策，永远比分散式猜谜更精准、更一致。
- **需要绝对全局一致性的安全/协议不变量**：例如全局加密标准或跨模块权限矩阵，不能交给各个地方节点自行发明。

## 已知失败模式与成本
- **过度详尽的中央计划（Fragile Micromanagement）**：主协调者在尚未看到一线真实文件结构前，就僵化地规定子智能体每一步必须调用哪一行命令，一旦现场稍有不同便整体卡死。
- **有损压缩失真**：前线节点在向中央汇总时丢掉了最关键的边界条件、异常备注或反例证据。

## AI 环境适配要点
- 委派时采取**“目标 + 约束 + 边界”意图式下达**（Intent-Based Delegation），让子智能体在现场利用自身上下文窗口做局部 tactical 决策。
- 同时规定**关键异常与结构化指标必须原样保留**，避免多层摘要把地方性关键事实彻底抹平。

## 参考来源
- Hayek, F. A. (1945). The Use of Knowledge in Society. *American Economic Review*, 35(4), 519–530.

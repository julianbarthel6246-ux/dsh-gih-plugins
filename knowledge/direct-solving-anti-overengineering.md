---
id: direct-solving-anti-overengineering
title: 直接求解优先（何时不进行额外组织）
type: anti-pattern
disciplines:
  - ai-computer-science
alt_labels:
  - 避免过度编排
  - 零工具直答
  - Direct Solving First
status: verified
license_basis: original-synthesis
related_capabilities:
  - llm.route.deepseek
  - env.meter.token
evidence_grade: high
---

## 核心思想
组织能力、多智能体与外部工具是手段而非目的。如果模型凭借已有知识和单步推理即可准确可靠地完成任务，不进行额外组织往往是最快、最准、成本最低的最优解。

## 适用条件
- 概念解释、文本改写、逻辑推理、短代码生成、常识问答等无需外部实时状态或重计算的任务。

## 反适用条件与何时不组织
- 需要真实本地文件操作、精确数值/符号计算、实时网络事实核查或超长上下文跨源整合的任务。

## 已知失败模式与成本
- 为显摆“智能体感”而无意义拆分子任务或调用冗余工具，反而引入上下文截断、传递失真与延迟暴增。

## AI 环境适配要点
默认从直接求解出发，仅当出现明确能力缺口（缺实时数据、缺确定性计算、缺文件/工具执行权、或任务天然可并行拆分）时再逐步升级组织复杂度。

## 参考来源
- Anthropic (2024). Building Effective Agents（倡导从最简可工作方案出发，仅在收益明确时增加编排复杂度）.

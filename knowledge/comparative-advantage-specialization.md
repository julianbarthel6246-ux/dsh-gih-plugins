---
id: comparative-advantage-specialization
title: 比较优势与异构模型分工
type: principle
disciplines:
  - economics-operations-research
alt_labels:
  - 相对效率分工
  - 模型分层路由
  - Comparative Advantage & Heterogeneous Routing
status: verified
license_basis: original-synthesis
related_capabilities:
  - llm.route.pi_ai
  - llm.route.deepseek
  - core.shell.bash
evidence_grade: high
---

## 核心思想
即使强模型在所有子任务上拥有绝对优势，也应聚焦于机会成本最高的复杂推理，将机械抽取、确定性计算与批量格式化交给脚本或轻量模型，以最大化整体效率。

## 适用条件
- 同时包含深度推理与大量确定性/批处理步骤的复合任务。
- 环境中同时存在脚本工具、轻量模型与强推理模型。

## 反适用条件与何时不组织
- 步骤极少、单次调用即可直接解决的简单任务（路由切换开销大于收益）。

## 已知失败模式与成本
- 错配路由：把隐含深推理边界派给弱模型导致上游返工。
- 频繁搬运上下文推高总输入成本。

## AI 环境适配要点
遵循“确定性脚本 > 轻量模型 > 强推理模型”的实用阶梯，对关键输出保留校验与升级回退通道。

## 参考来源
- Ricardo, D. (1817). On the Principles of Political Economy and Taxation. John Murray.

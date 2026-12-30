---
id: context-rot-attention-dilution-case
title: 失败案例：上下文腐化与注意力稀释（Context Rot）
type: case-study
disciplines:
  - ai-computer-science
  - cognitive-science
alt_labels:
  - Context Rot
  - Lost in the Middle
  - 长上下文注意力衰减
status: verified
license_basis: original-synthesis
related_capabilities:
  - ctx.compaction.basic
  - ctx.pruner.tool_result
  - ctx.branch.session
evidence_grade: high
---

## 核心思想
即便现代 LLM 拥有 100K–1M+ 的标称上下文窗口，模型的**有效推理与约束遵循质量**仍会随着无关噪声、过时草稿和海量原始工具输出不断堆积而持续退化（Context Rot）。关键事实被淹没在窗口中段（Lost in the Middle），导致模型遗漏早期的明确约束、混淆新旧版本状态或退化为表面复述。

## 适用条件
- 诊断长会话或多轮调研后期为何“模型突然变笨了、忘了最早的用户要求、或者重复犯刚才已经纠正过的错”。
- 决定何时应执行上下文压缩、修剪工具返回、或将长任务拆分至干净的子智能体上下文中。

## 反适用条件与何时不组织
- **小规模高信噪比上下文**：当所有相关材料都很紧凑、无冗余矛盾且总量远低于模型高可靠甜点区时，不必过度压缩——激进摘要反而会丢失关键数字与精确边界条件。

## 已知失败模式与成本
- **倾倒式工具调用（Dump-Everything Anti-Pattern）**：把 500KB 的日志、整个 `node_modules` 搜索列表或完整 HTML 直接塞进主对话窗口，瞬间挤垮信噪比。
- **有损压缩失忆**：在没有保留硬锚点（关键 ID、文件路径、精确数值、已核查结论）的情况下盲目做自动摘要，导致后半程凭印象编造细节。

## AI 环境适配要点
- **隔离重活，回传精华**：将大文件读取、长网页浏览和多轮试错下放给独立子智能体或本地脚本过滤，主窗口只接收结构化结论与引用路径。
- **首尾锚定 + 阶段性清理**：将关键硬约束和最终目标保持在注意力敏感区，定期清理已被取代的中间草稿与失败报错堆栈。

## 参考来源
- Liu, N. F. et al. (2024). Lost in the Middle: How Language Models Use Long Contexts. *Transactions of the Association for Computational Linguistics (TACL)*, 12, 157–173.
- Hong, K., Troynikov, A., & Huber, J. (2025). Context Rot: How Increasing Input Tokens Impacts LLM Performance. *Chroma Research*.

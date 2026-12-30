---
id: progressive-disclosure-context-budget
title: 渐进式信息披露与上下文注意力经济
type: pattern
disciplines:
  - ai-computer-science
alt_labels:
  - Progressive Disclosure
  - Context Budgeting
status: verified
license_basis: original-synthesis
related_capabilities:
  - mem.procedural.skill_store
  - ctx.pruner.tool_result
evidence_grade: high
---

## 核心思想
上下文窗口不仅是容量上限，更是稀缺注意力预算；默认只呈现极简索引（L0-L1），仅在需要时按需展开完整契约与文档（L2-L3），可同时扩展能力边界与推理精度。

## 适用条件
- 接入数十至上千项工具、MCP 服务、技能与知识文档的开放能力空间。

## 反适用条件与何时不组织
- 当前任务唯一核心文件或极短关键约束，应直接完整读取避免二次漏检。

## 已知失败模式与成本
- 全量灌入导致注意力稀释与工具选择退化；过度摘要导致丢失关键边界条件。

## AI 环境适配要点
结合 cap_discover（L1-L2）、cap_inspect（L3）与每步活跃工具上限，让大生态与小上下文并存。

## 参考来源
- Nielsen, J. (2006). Progressive Disclosure.
- Liu, N. F. et al. (2024). Lost in the Middle (TACL).
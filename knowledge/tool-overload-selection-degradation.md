---
id: tool-overload-selection-degradation
title: 工具过载与选择退化反模式
type: anti-pattern
disciplines:
  - ai-computer-science
  - cognitive-science
alt_labels:
  - Tool Overload
  - Tool Selection Degradation
  - 希克定律工具菜单膨胀
status: verified
license_basis: original-synthesis
related_capabilities:
  - mcp.client.core
  - meta.ptc.runtime
  - mem.procedural.skill_store
evidence_grade: high
---

## 核心思想
根据认知心理学中的希克定律（Hick's Law）与 LLM 工具调用实证研究：同时向模型暴露大量功能重叠、Schema 繁杂的外部工具时，模型的**工具选择准确率显著下降、参数幻觉率上升、且每轮推理前都要为庞大的工具定义支付巨额固定 Token 税**。工具不是“挂得越多越强”，而是越精准、越正交越强。

## 适用条件
- 设计 MCP 工具集、多智能体角色权限切分或技能按需加载（Progressive Disclosure）机制时，用来评估当前工具暴露面是否过大。

## 反适用条件与何时不组织
- **工具数量很少且语义完全正交（如 5–12 个基础工具）**：无需额外引入一层“工具检索路由器”或复杂元工具，直接平铺暴露反而更快更直观。

## 已知失败模式与成本
- **近义词工具混淆**：同时挂载 `search_docs`、`find_files`、`query_kb`、`semantic_lookup` 等高度重叠的工具，导致模型反复调错工具或漏掉真正权威的数据源。
- **Schema 税吞噬预算**：尚未开始处理用户请求，光是几十个 MCP 工具的 JSON Schema 就已占去数万 Token 上下文。

## AI 环境适配要点
- **按角色最小化挂载（Least-Privilege Tool Scoping）**：让子智能体只看到完成当前切片所需的最小正交工具集。
- **渐进式披露 + 代码即动作**：常用原子动作少而精；遇到复杂组合逻辑或大规模目录遍历时，优先通过按需加载的 Skill 或本地执行 Python/Bash 脚本替代堆砌大量细碎专用工具。

## 参考来源
- Hick, W. E. (1952). On the rate of gain of information. *Quarterly Journal of Experimental Psychology*, 4(1), 11–26.
- Lumer, E. et al. (2025). ScaleMCP / ToolRAG studies on LLM tool-selection accuracy under large toolsets.

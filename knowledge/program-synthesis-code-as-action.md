---
id: program-synthesis-code-as-action
title: 程序合成与代码即行动：何时写临时脚本胜过多次工具调用
type: pattern
disciplines:
  - ai-computer-science
alt_labels:
  - Code as Action
  - Program Synthesis
status: verified
license_basis: original-synthesis
related_capabilities:
  - meta.ptc.runtime
  - meta.creator.plugin
  - math.python.scipy
evidence_grade: high
---

## 核心思想
当任务涉及循环、批量过滤、精确统计或多次串行工具调用时，直接编写一段在沙箱中执行的临时程序（Code as Action / PTC）比逐轮自然语言调用更准、更快、更省上下文。

## 适用条件
- 大表统计、批量文件清洗、数值求解与多工具数据流水线。

## 反适用条件与何时不组织
- 单次简单查询或纯语义写作任务（写脚本反而画蛇添足）。

## 已知失败模式与成本
- 用模型心算代替代码导致算术误差；或为简单操作写冗长脆弱脚本陷入调试循环。

## AI 环境适配要点
善用 DSH 的 dsh-code-runtime（PTC）与 cap_create：语义决策留给模型，循环与精确计算交给沙箱代码。

## 参考来源
- Wang, X. et al. (2024). Executable Code Actions Elicit Better LLM Agents (CodeAct, ICML).
---
id: bounded-rationality-heuristics
title: 有限理性与快速节俭启发式
type: principle
disciplines:
  - cognitive-science
  - economics-operations-research
alt_labels:
  - Bounded Rationality
  - Fast and Frugal Heuristics
  - 满意解与计算预算约束
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.meter.token
  - task.plan.tracker
  - mem.procedural.skill_store
evidence_grade: high
---

## 核心思想
真实决策者永远面临**信息不完备、算力/时间有限、上下文窗口有界**三重约束，因此“全局无边界最优解”在大多数现实任务中既不可计算也不经济。西蒙与吉仁泽的研究表明：在不确定环境中，结构良好的**快速节俭启发式（Fast and Frugal Heuristics）**与“满意解（Satisficing）”规则，往往比追求全参数精确优化的复杂模型更稳健、更抗过拟合。

## 适用条件
- 在搜索空间巨大、收益递减明显的调研、选型和代码排障任务中设定务实的停止规则与初筛启发式。
- 在预算受限的边缘或高频调用场景下，用简洁明确的决策树/检查表替代昂贵的多轮全量推理。

## 反适用条件与何时不组织
- **高风险、低容错且可精确求解的问题**：例如金融复利计算、密码学参数、编译器类型约束或明确存在数学最优解的运筹优化问题，绝不能用“差不多就行”的启发式敷衍，应直接调用确定性代码求解器。
- **启发式已被环境变化证伪**：一旦底层条件改变（如 API 语义升级），盲目沿用旧经验规则会导致系统性偏差。

## 已知失败模式与成本
- **伪精确浪费（False Precision）**：花费 80% 的 Token 去比较两个差异仅 1% 的次要选项，耗尽了本该用于核心交付的预算。
- **过早满足（Premature Satisficing）**：把第一个看似能跑通的脆弱方案当成满意解，跳过了最基本的边界测试。

## AI 环境适配要点
- 将常用领域启发式固化为轻量级、可按需加载的 **Skill / 检查清单**（而非每次从零长篇推导）。
- 明确“何时够好可以停”的验收阈值（Satisficing Threshold）：核心事实verified、测试通过、主要边界覆盖后立即收口，不在边际收益趋零的修饰上无限打磨。

## 参考来源
- Simon, H. A. (1955). A Behavioral Model of Rational Choice. *Quarterly Journal of Economics*, 69(1), 99–118.
- Gigerenzer, G., & Todd, P. M. (1999). *Simple Heuristics That Make Us Smart*. Oxford University Press.

---
id: anchoring-bias-premature-convergence
title: 锚定效应与过早收敛陷阱
type: anti-pattern
disciplines:
  - cognitive-science
  - ai-computer-science
alt_labels:
  - Anchoring Bias
  - Premature Convergence
  - 首轮草稿锁定效应
status: verified
license_basis: original-synthesis
related_capabilities:
  - ctx.branch.session
  - agent.pattern.cross_verify
  - agent.pattern.fanout
evidence_grade: high
---

## 核心思想
决策者一旦首先接触到某个具体数值、初稿方案或假设框架（即使它只是随机的或粗略的起点），后续所有的估算、评审与修改都会被强烈地拉向该“锚点”，调整幅度远远不足。在 LLM 上下文中，模型自回归生成的**第一段草稿或第一个子智能体的发言**会成为极强的注意力锚点，导致系统过早收敛到平庸甚至错误的局部解。

## 适用条件
- 设计需要发散思维、多方案权衡、代码架构评审或数值估算的独立评估流程时，用来识别并打破锚定风险。

## 反适用条件与何时不组织
- **任务目标唯一且存在现成标准答案**：例如修复一个已精确复现的编译错误或套用既定数据 Schema，此时紧跟唯一正确事实不是锚定偏见，而是高效收敛。
- **预算极低且结果可轻易修改的日常小事**：不必为每个简单回复都并行开 3 个盲审分支去抗锚定。

## 已知失败模式与成本
- **群体串行评审退化**：在“A 写初稿 → B 在 A 的基础上改 → C 再点评”的串行流水线中，B 和 C 很难推翻 A 的底层结构，只能做表面润色。
- **先入为主的数字污染**：用户或某篇过时博客随口提了一个错误基准值，模型后续计算一直围绕该错误值微调。

## AI 环境适配要点
- **盲测并行（Blind Parallel Generation）**：面对高不确定性重要决策，先在**互不可见**的隔离上下文中独立生成 2–3 条差异化候选路径或估算，再汇总比对。
- **评审先立标尺后看草稿**：让独立评审者在阅读待审方案前，先基于原始需求独立列出 3–5 条必须满足的关键标准或潜在风险点。

## 参考来源
- Tversky, A., & Kahneman, D. (1974). Judgment under Uncertainty: Heuristics and Biases. *Science*, 185(4157), 1124–1131.

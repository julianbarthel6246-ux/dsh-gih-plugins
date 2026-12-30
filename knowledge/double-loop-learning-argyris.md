---
id: double-loop-learning-argyris
title: 双环学习与底层假设重审
type: principle
disciplines:
  - cybernetics-systems
  - organization-management
alt_labels:
  - Double-Loop Learning
  - 范式纠错
  - Argyris Single vs Double Loop
status: verified
license_basis: original-synthesis
related_capabilities:
  - mem.experience.dual_layer
  - agent.pattern.cross_verify
  - env.observer.runtime
evidence_grade: high
---

## 核心思想
**单环学习（Single-Loop Learning）**是在既定目标与规则下不断微调行动参数以消除误差（“把事情做对”）；**双环学习（Double-Loop Learning）**则在反复受挫或异常持续时，跳出当前执行循环，质疑并重写背后的核心假设、评价指标与控制变量（“做对的事情”）。

## 适用条件
- 当同一类错误在重试 2–3 次、不断微调局部补丁后仍反复出现时，强制触发高层假设审查。
- 复盘经验沉淀（将一次性的“补丁提示”提升为系统级约束或问题重新定义）。

## 反适用条件与何时不组织
- **局部确定性执行缺陷**：例如明显的语法拼写错误、临时网络超时或参数漏传，只需单环重试即可解决；动辄升格为“重新审视系统哲学与顶层目标”只会造成无休止的过度反思与行动瘫痪。
- **时间极度紧迫的止血期**：事故响应第一阶段优先单环回滚/熔断，双环复盘留待事后离线执行。

## 已知失败模式与成本
- **无限元循环（Analysis Paralysis）**：智能体陷入“反思自己为何反思失败”的递归泥潭，Token 耗尽却未产出一行有效修复。
- **防御性习惯（Defensive Routines）**：表面宣称在做双环学习，实则只是把旧假设换了套更漂亮的术语继续坚持。

## AI 环境适配要点
- 建立明确的“单环 → 双环”升级触发器：同一测试连续失败 2 次且改动高度相似时，暂停编码，显式列出当前正在依赖的 3 个隐式假设并逐一证伪。
- 将双环结论写入跨会话长期经验库，避免后续任务重蹈覆辙。

## 参考来源
- Argyris, C., & Schön, D. A. (1978). *Organizational Learning: A Theory of Action Perspective*. Addison-Wesley.

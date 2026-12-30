---
id: multi-agent-echo-chamber-case
title: 失败案例：多智能体回音室与无限互赞循环
type: case-study
disciplines:
  - ai-computer-science
alt_labels:
  - Multi-Agent Echo Chamber
  - Sycophancy Loop
status: verified
license_basis: original-synthesis
related_capabilities:
  - agent.pattern.cross_verify
  - env.meter.token
evidence_grade: high
---

## 核心思想
多个同源 LLM 智能体在缺乏外部客观检验信号时互相审阅与讨论，极易陷入礼貌互赞、共同强化幻觉或无休止“讨论如何改进”的空转循环。

## 适用条件
- 设计多智能体辩论、评审或团队协作停止条件时的反面警示。

## 反适用条件与何时不组织
- 引入外部确定性检验（单元测试、代码执行、真实检索）可有效打破纯文本回音室。

## 已知失败模式与成本
- 消耗数倍 Token 后产出的最终方案与初稿并无实质改进，甚至因互相附和更自信地犯错。

## AI 环境适配要点
严格限定多智能体互评轮次（1–2 轮），强制冷启动隔离草稿，并尽可能用可执行测试替代纯口头辩论。

## 参考来源
- Cemri, M. et al. (2025). Why Do Multi-Agent LLM Systems Fail? (MAST Taxonomy).
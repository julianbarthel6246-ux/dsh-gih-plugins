---
id: independent-verification
title: 独立交叉验证
type: pattern
disciplines:
  - scientific-method
alt_labels:
  - 独立复核
  - 交叉校验
  - Independent Cross-Verification
status: verified
license_basis: original-synthesis
related_capabilities:
  - llm.route.pi_ai
  - agent.subagent.spawn
  - math.python.sympy
evidence_grade: high
---

## 核心思想
重要结论不能仅依赖单一生成者的自洽表述，而应由彼此独立、最好采用不同信息路径或检验方法的执行者重复验证。独立性消除共同误差与确认偏误，使错误在输出前被暴露。

## 适用条件
- 高风险、不可逆或外部可见的产出（代码合并、财务计算、事实报告、安全审查）。
- 任务存在明确的可核验标准（测试套件、原始数据、逻辑约束）。

## 反适用条件与何时不组织
- 低风险草稿、头脑风暴或一次性探索性问答。
- 客观确定性任务已能由单次编译器、校验器或公式直接判定。

## 已知失败模式与成本
- 伪独立：验证者共享同一推理草稿或同源模型，导致系统性共振幻觉。
- Token 消耗与延迟至少翻倍。

## AI 环境适配要点
验证者应尽量冷启动（仅接收原始任务与待审产物），优先结合异构模型或外部确定性工具（代码/测试执行），并限制复核轮次上限（1-2 轮）。

## 参考来源
- Open Science Collaboration (2015). Estimating the reproducibility of psychological science. Science, 349(6251).
- Ioannidis, J. P. A. (2005). Why Most Published Research Findings Are False. PLoS Medicine, 2(8).

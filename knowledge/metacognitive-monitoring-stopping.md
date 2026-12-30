---
id: metacognitive-monitoring-stopping
title: 元认知监控与停止法则
type: pattern
disciplines:
  - cognitive-science
alt_labels:
  - 自我监控
  - 置信度校准
  - Metacognitive Monitoring & Stopping
status: verified
license_basis: original-synthesis
related_capabilities:
  - env.meter.token
  - ctx.compaction.basic
  - task.workflow.dag
evidence_grade: high
---

## 核心思想
高阶智能不仅执行一阶解题，还持续进行二阶监控：评估当前理解是否充分、策略是否有效、是否该换路线或停止。

## 适用条件
- 开放式研究、复杂调试或多步探索等路径高度不确定的任务。
- 容易陷入重复试错或上下文膨胀的长链执行。

## 反适用条件与何时不组织
- 步骤确定、单次即可完成的常规动作（强行每步反思只会浪费算力）。

## 已知失败模式与成本
- 元认知错觉：对错误答案同样输出高置信度自述。
- 过度内耗：反思篇幅超过实际推进。

## AI 环境适配要点
将监控锚定到可观测信号（重复报错、进展增量、步数预算），触发停滞时果断换路径、求助或止损。

## 参考来源
- Flavell, J. H. (1979). Metacognition and cognitive monitoring. American Psychologist, 34(10), 906-911.

---
id: requisite-variety-ashby
title: 阿什比必要多样性定律
type: principle
disciplines:
  - cybernetics-systems
alt_labels:
  - 多样性吸收
  - 控制器匹配原则
  - Law of Requisite Variety
status: verified
license_basis: original-synthesis
related_capabilities:
  - mcp.client.core
  - meta.creator.plugin
  - env.inspect.cordis
evidence_grade: high
---

## 核心思想
唯有“多样性”才能吸收“多样性”。若环境扰动远超控制器的响应能力集，系统必然在边界处失控；可通过扩大开放能力集或压缩环境输入多样性来恢复可控性。

## 适用条件
- 开放式真实环境中决定是否需要发现新工具、创造临时能力或引入外部服务。
- 诊断固定工作流在长尾场景频繁失灵的原因。

## 反适用条件与何时不组织
- 输入枚举完全已知的封闭低维任务（堆砌过多工具反而降低选择精度）。

## 已知失败模式与成本
- 策略不足导致盲目重试；策略过度膨胀导致上下文过载和误路由。

## AI 环境适配要点
通过渐进式能力发现按需扩容，同时把每步活跃工具数控制在健康阈值内。

## 参考来源
- Ashby, W. R. (1956). An Introduction to Cybernetics. Chapman & Hall.

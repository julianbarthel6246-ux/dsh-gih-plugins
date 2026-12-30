---
id: ant-colony-pheromone-evaporation
title: 信息素挥发机制：经验遗忘为何必要
type: pattern
disciplines:
  - biology-complex-systems
alt_labels:
  - Pheromone Evaporation
  - Adaptive Forgetting
status: verified
license_basis: original-synthesis
related_capabilities:
  - mem.experience.dual_layer
  - mem.graph.graphiti
evidence_grade: high
---

## 核心思想
群体适应中，正反馈（强化有效路径）必须搭配信息素自然挥发（遗忘），才能打破早期偶然次优锁定并在环境变化时释放探索空间。

## 适用条件
- 跨会话经验库、工具偏好权重与动态知识缓存治理。

## 反适用条件与何时不组织
- 审计日志、原始执行轨迹与不可变事实记录不得随意自动删除。

## 已知失败模式与成本
- 经验只写不衰导致陈旧规则永久误导；挥发过快则无法积累稳定规律。

## AI 环境适配要点
对经验假设引入状态演化（unverified -> verified / refuted / superseded），环境或模型升级后允许主动降权或废弃旧假设。

## 参考来源
- Dorigo, M., Maniezzo, V., & Colorni, A. (1996). Ant system (IEEE TSMC).
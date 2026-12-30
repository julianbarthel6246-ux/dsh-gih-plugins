---
id: working-memory-chunking-bottleneck
title: 工作记忆组块与注意力瓶颈
type: principle
disciplines:
  - cognitive-science
alt_labels:
  - 组块压缩与认知负荷
  - Working Memory & Chunking
status: verified
license_basis: original-synthesis
related_capabilities:
  - ctx.compaction.basic
  - ctx.pruner.tool_result
evidence_grade: high
---

## 核心思想
工作记忆一次只能高效处理有限数量的“信息组块”；通过结构化抽象把零散细节打包为有意义的组块，能显著降低认知负荷并提升推理准确率。

## 适用条件
- 上下文长度增长、工具定义繁多或跨多文件综合分析时。

## 反适用条件与何时不组织
- 需要逐字符精确核对源码、密钥或数字时，不可用粗糙组块替代原文。

## 已知失败模式与成本
- 信息过载导致“迷失在中间”，或过度抽象丢失关键例外条件。

## AI 环境适配要点
通过渐进披露与按需工具裁剪，将当前步骤活跃上下文聚焦于最核心的少量组块。

## 参考来源
- Miller, G. A. (1956). The Magical Number Seven, Plus or Minus Two.
- Sweller, J. (1988). Cognitive Load Theory.
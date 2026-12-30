---
id: negative-feedback-homeostasis
title: 负反馈与稳态控制
type: principle
disciplines:
  - cybernetics-systems
alt_labels:
  - 闭环调节
  - 稳态维持
  - Negative Feedback & Homeostasis
status: verified
license_basis: original-synthesis
related_capabilities:
  - core.shell.bash
  - swe.lsp.diagnostics
  - env.meter.token
evidence_grade: high
---

## 核心思想
通过持续测量当前输出与目标状态的偏差并将偏差信号反向输入控制器以抵消偏离，系统可在扰动下维持稳定，而非靠一次性开环预测碰运气。

## 适用条件
- 存在外部噪声或环境变化的长程执行任务（写代码→跑测试→修正）。
- 需要维持质量、成本或延迟在目标区间内。

## 反适用条件与何时不组织
- 缺乏可靠客观评估信号的纯主观任务（噪声反馈会驱动系统偏离）。
- 单次快速生成即可满足需求的小任务。

## 已知失败模式与成本
- 反馈过调导致在两种方案间来回震荡。
- 指标异化：为迎合代理指标而跳过真实测试。

## AI 环境适配要点
优先采用客观硬信号（测试退出码、类型检查、数据校验）而非模型自我打分，并限制单轮修正步长。

## 参考来源
- Wiener, N. (1948). Cybernetics: Or Control and Communication in the Animal and the Machine. MIT Press.

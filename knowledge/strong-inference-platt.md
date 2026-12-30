---
id: strong-inference-platt
title: 强推理与竞争性假设鉴别实验
type: pattern
disciplines:
  - scientific-method
alt_labels:
  - Strong Inference
  - Multiple Working Hypotheses
  - 关键判别实验
status: verified
license_basis: original-synthesis
related_capabilities:
  - core.shell.bash
  - swe.test.pytest
  - agent.pattern.fanout
evidence_grade: high
---

## 核心思想
普拉特（John R. Platt）指出，科学进展最快的方法并非围绕“自己偏爱的一个假说”反复收集佐证，而是系统性执行四步循环：(1) 设计多个**互斥的竞争性假设**；(2) 设计一个能**干净利落地排除其中至少一个假设的关键实验**；(3) 执行实验并得到清晰结果；(4) 对幸存假设重复上述循环。

## 适用条件
- 面临“症状相同、原因可能有 3–4 种”的疑难 Bug 排查、性能骤降诊断或技术方案选型。
- 防止单线程陷入确认偏误（只不断尝试验证第一个猜到的原因）。

## 反适用条件与何时不组织
- **根因已由堆栈跟踪或明确报错直指单一位置**：无需强行凑出 3 个假竞争假设来显得“很科学”，直接修复并跑回归测试即可。
- **无法隔离变量的黑盒环境**：若实验成本极高或破坏性极大，应优先用只读日志/源码静态分析缩小范围，而非盲目运行破坏性试探。

## 已知失败模式与成本
- **确认性实验（Non-discriminating Test）**：跑了一大堆测试，但这些测试在“假设 A 为真”和“假设 B 为真”时都会通过（或都失败），零信息增益地消耗预算。
- **假互斥遗漏**：候选假设列表没有覆盖真实根因（比如真实原因是二者叠加或第三方环境问题），导致排除完所有预设选项后陷入死胡同。

## AI 环境适配要点
- 面对连续 1 次未解决的非平凡故障，立刻列出 **2–3 个最可能的竞争假说**，并优先执行**耗时最短、区分度最高**的那一个只读探测命令（如直接检查环境变量、版本或最小复现脚本）。
- 每次排查输出明确写清“本测试结果排除了哪个假设，而非仅贴一堆日志”。

## 参考来源
- Platt, J. R. (1964). Strong Inference. *Science*, 146(3642), 347–353.
- Chamberlin, T. C. (1890). The Method of Multiple Working Hypotheses. *Science*, 15(366), 92–96.

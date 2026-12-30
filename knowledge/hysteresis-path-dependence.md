---
id: hysteresis-path-dependence
title: 滞后效应与路径依赖锁定
type: principle
disciplines:
  - cybernetics-systems
  - economics-operations-research
alt_labels:
  - Hysteresis
  - Path Dependence
  - 不可逆锁定
status: verified
license_basis: original-synthesis
related_capabilities:
  - ctx.branch.session
  - swe.git.mcp
  - mem.experience.dual_layer
evidence_grade: high
---

## 核心思想
**滞后效应（Hysteresis）**指系统当前状态不仅取决于当前输入，还深刻依赖于它所经历的历史轨迹；即使引起偏差的外部刺激完全消失，系统也不会自动回到原点。早期一个微小的随机设计选择、上下文污染或技术选型，会通过正反馈沉淀为高昂的切换成本与**路径依赖（Path Dependence）**。

## 适用条件
- 识别多轮对话中为何“虽然已经纠正了错误前提，模型输出仍隐隐受旧方案拖累”。
- 在不可逆或高切换成本的架构决策（数据 Schema、核心依赖、对外协议）前，提前做小规模分叉验证。

## 反适用条件与何时不组织
- **无状态、可幂等重置的纯函数操作**：只要可以廉价地销毁上下文重开（Clean Reset）或用 Git 回滚，就不必过度担忧历史包袱。
- **过度纠结早期最优性**：在高度探索期，过早追求“绝对没有路径依赖的完美架构”会拖垮迭代速度。

## 已知失败模式与成本
- **上下文毒化（Context Poisoning）**：在长会话中反复修补一个走歪的初稿，即使后来推翻了原指令，旧草稿的措辞和假设仍留在窗口里，产生持续锚定与滞后漂移。
- **沉没架构锁定**：因为早期选了不合适的工具或目录结构，后续所有功能都被迫写兼容胶水代码。

## AI 环境适配要点
- 面对严重走偏的任务，**果断新开干净会话或分支（Clean Fork/Reset）**，只携带提炼后的 verified 事实，而不是试图在已被污染的长上下文里“口头忘掉刚才的内容”。
- 关键状态改动使用可回滚的检查点（Git Commit / Snapshot），降低从错误路径退出的成本。

## 参考来源
- Arthur, W. B. (1989). Competing Technologies, Increasing Returns, and Lock-In by Historical Events. *The Economic Journal*, 99(394), 116–131.
- David, P. A. (1985). Clio and the Economics of QWERTY. *American Economic Review*, 75(2), 332–337.

---
name: gih-direct-solving-first
description: 优先判断是否可直接完成任务；需要时再按需发现工具、查阅组织机制或记录经验。
whenToUse: 当你想确认是否可以直接作答，或决定是否需要启用额外工具与组织能力时。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.1.0-rc.1
---

# 按需启用：可以直接完成时无需额外流程

- **始终保留直接作答的自由**：简单问答、常识解释、翻译、润色或已知做法的任务，可以直接完成，不必调用任何 GIH 工具、创建组织节点或写入记忆。
- **按需发现与学习**：遇到不熟悉的接口或重复性计算，可按需使用 `cap_discover` 查找能力、`cap_inspect` 查看契约与反例、`cap_dry_run` 做静态预检（`executed:false`），再决定是否通过 `org_manage(activate_tools)` 启用或直接调用。
- **按需借鉴组织机制**：面对容易跑偏、需要交叉核对或保留反对意见的任务，可按需调用 `org_knowledge_query({ id, view: "practice" })` 只抽取单个机制的最小做法，也可以直接用自然语言定义自创分工，不强制套用完整模板。
- **按需记录可质疑经验**：仅当希望将基于真实 `traceIds` 的观察留作后续检验时才调用 `exp_record`；当前任务约束放进 `ctx_manage` 即可，不自动固化为永久规则。

如果目标取决于文件状态、命令输出或宿主权限，请依据真实工具返回作答，缺少证据时如实说明限制。

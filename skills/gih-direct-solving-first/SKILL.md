---
name: gih-direct-solving-first
description: 默认优先启动 GIH 两步核验流程；仅纯寒暄或单行常识问答直接作答。
whenToUse: 任何开发、网页/视觉创作、数据分析、排错、重构或评审任务的起步决策。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.5
---

# 默认优先启动 GIH 两步核验流程

- **除纯寒暄或单行常识问答外，所有实质性任务（编码、网页/SVG/视觉创作、数据处理、排错、重构、方案评审）请默认主动执行“起步两步”**：
  1. 第一步直接并行调用 `cap_discover({"installedOnly":true})` 核对已就绪工具，以及 `org_knowledge_query` 检索适用的验证清单与反模式（如独立验证、过早收敛、同行评审）；
  2. 第二步用 `ctx_manage({"action":"mem_set",...})` 锁定核心目标、约束与验收标准；发现适用的 optional 本地计算工具时，用 `org_manage(activate_tools / run_graph)` 启用与组合执行；关键交付或修复完成后按清单独立自检，并用 `exp_record` 沉淀带客观 `traceIds` 证据的经验。
- **仅纯寒暄或单行常识问答**（如 `hi`、`你好`、`1+1`、简短概念确认）：可直接作答，无需创建节点或发起多余工具调用。

如果目标取决于文件状态或执行结果，请据真实可用的工具与返回作答，缺少证据时说明限制。

---
name: gih-self-organization
description: 需要自行组织能力时，了解可选的结构与调整手段。
whenToUse: 需要自行组织能力时，了解可选的结构与调整手段。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0
---

# 需要自行组织能力时，了解可选的结构与调整手段

可用 org_knowledge_query 查人类组织经验，包括何时不适用。用 org_manage 的 snapshot 保存当前组织图和活动工具，再按需要激活、撤回、连接节点或回滚。add_node 或 connect 只是规划，不会创建代理。model_route 只返回建议。当前代理之外的真实工作需依赖已提供的宿主接口。任务很小时可以跳过所有组织操作。

## Optional v3.2 Goal & Organization Review Reference

- 可按需通过 `org_knowledge_query({ id: "mech_role_goal_org_reviewer", view: "practice" })` 查看目标与组织审视的最小做法。
- 可用 `org_manage({ action: "prepare_review", params: { target: { kind: "plan", planId } } })` 提供方案最小投影征求简化或改派建议；任何组织变更仍须主办者显式提交 `revise_org`。

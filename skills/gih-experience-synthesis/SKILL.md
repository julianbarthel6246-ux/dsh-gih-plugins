---
name: gih-experience-synthesis
description: 从真实工具结果提炼带证据、可被修正的经验。
whenToUse: 从真实工具结果提炼带证据、可被修正的经验。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0
---

# 从真实工具结果提炼带证据、可被修正的经验

用 cap_inspect 查指定工具的 learning 视图。recent_factual_traces 中的 trace_id 必须实际存在、来自本代理、指向同一工具和同一版本。没有合适记录时，保留不确定性。

exp_record 需要 taskContext、capabilityId、actionDescription、observedResultDescription、interpretationDescription、traceIds。将观察和解释分开，略去敏感正文。exp_query 可按 capabilityId 检索。本代理内的假说没有自动升级为事实或跨会话记忆。

## Optional v3.2 Experience Review Reference

- 可按需通过 `org_knowledge_query({ id: "mech_role_experience_reviewer", view: "practice" })` 查看经验评议与反例审查的最小做法。
- 评议历史经验时，先用 `org_manage({ action: "prepare_review", params: { target: { kind: "experience", experienceId } } })` 生成最小摘要，再由主办者显式决定是否调用 `challenge_experience`、`refute_experience` 或修订。

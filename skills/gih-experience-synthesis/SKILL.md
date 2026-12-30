---
name: gih-experience-synthesis
description: 从真实工具结果提炼带证据、可被修正的经验。
whenToUse: 从真实工具结果提炼带证据、可被修正的经验。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0-rc.2
---

# 从真实工具结果提炼带证据、可被修正的经验

用 cap_inspect 查指定工具的 learning 视图。recent_factual_traces 中的 trace_id 必须实际存在、来自本代理、指向同一工具和同一版本。没有合适记录时，保留不确定性。

exp_record 需要 taskContext、capabilityId、actionDescription、observedResultDescription、interpretationDescription、traceIds。将观察和解释分开，略去敏感正文。exp_query 可按 capabilityId 检索。本代理内的假说没有自动升级为事实或跨会话记忆。

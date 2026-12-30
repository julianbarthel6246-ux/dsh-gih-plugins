---
name: gih-blackboard-coordination
description: 在同一代理内记录分工、进展和版本冲突。
whenToUse: 在同一代理内记录分工、进展和版本冲突。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0-rc.2
---

# 在同一代理内记录分工、进展和版本冲突

用 `org_manage({"action":"blackboard_read","params":{"key":"review"}})` 查看已有记录。写入时使用 blackboard_write，传递 key、value、owner，更新已有条目可提供 expectedVersion。若版本冲突，先读最新状态。blackboard_claim 接受 key 和 owner。黑板只属于本代理，记录 owner 不代表其他代理已收到消息或执行任务。

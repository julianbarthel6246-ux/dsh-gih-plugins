---
name: gih-context-branching
description: 在当前代理中对比不同方案的工作记忆。
whenToUse: 在当前代理中对比不同方案的工作记忆。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0-rc.2
---

# 在当前代理中对比不同方案的工作记忆

使用 ctx_manage 的 mem_set 和 mem_get，params 含 key，写入还需 value。branch_create 与 branch_switch 用 params.name 指定分支。分支只保存插件工作记忆，无法复制宿主历史或撤销外部操作。status 只给出输入估算。compact 的返回应查看 compacted，未接入时不会压缩宿主会话。

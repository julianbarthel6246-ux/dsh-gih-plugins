---
name: gih-org-retrospective
description: 任务受阻或代价过高时，回顾当前组织方案。
whenToUse: 任务受阻或代价过高时，回顾当前组织方案。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0-rc.2
---

# 任务受阻或代价过高时，回顾当前组织方案

可以比较 org_manage 的 status、topology_analyze 与 diff，后者需要 params.snapshot_id。反思哪些操作产生了可观察的进展，哪些只增加了开销。若要参考反例，用 org_knowledge_query 按 query 搜索，再按 id 读适用边界、成本和来源。回滚只恢复关系图与活动工具集合。

---
name: gih-cold-start-verification
description: 初次接触某项能力时，理解预检、实际返回与证据的区别。
whenToUse: 初次接触某项能力时，理解预检、实际返回与证据的区别。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0
---

# 初次接触某项能力时，理解预检、实际返回与证据的区别

cap_inspect 的 learning 视图可查真实契约。用 `cap_dry_run({"id":"gih_tokenize","args":{"input":{"text":"One two one"}}})` 只检查结构。executed 为 false 表示没有执行。预检不检查全部业务约束，无权替代授权。若任务需要且已获授权，可在工具可见后实际调用，核对返回和业务状态。对不熟悉的外部操作，先确认影响范围。

## Optional v3.2 Review & Independence Reference

- 可按需通过 `org_knowledge_query({ id: "mech_role_independent_reviewer", view: "practice" })` 查看独立复核与质询的最小做法。
- 如需冻结待审产物并关联真实宿主反馈，可使用 `org_manage` 的 `prepare_review`、`record_judgment`、`review_status`、`close_review`（仍遵循独立判断与三层证据隔离，语义意见不代替机器验收）。

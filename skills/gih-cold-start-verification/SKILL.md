---
name: gih-cold-start-verification
description: 初次接触某项能力时，理解预检、实际返回与证据的区别。
whenToUse: 初次接触某项能力时，理解预检、实际返回与证据的区别。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0-rc.2
---

# 初次接触某项能力时，理解预检、实际返回与证据的区别

cap_inspect 的 learning 视图可查真实契约。用 `cap_dry_run({"id":"gih_tokenize","args":{"input":{"text":"One two one"}}})` 只检查结构。executed 为 false 表示没有执行。预检不检查全部业务约束，无权替代授权。若任务需要且已获授权，可在工具可见后实际调用，核对返回和业务状态。对不熟悉的外部操作，先确认影响范围。

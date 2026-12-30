---
name: gih-capability-synthesis
description: 需要复用一段计算时，查看可选的组合与草稿接口。
whenToUse: 需要复用一段计算时，查看可选的组合与草稿接口。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0-rc.2
---

# 需要复用一段计算时，查看可选的组合与草稿接口

可查 `cap_inspect({"id":"cap_create","depth":"learning"})` 的完整示例。组合只接受已启用的本地计算成员，例如 gih_tokenize 与 gih_word_stats。前者按空白分词并转小写，后者读取词数组。若现有工具能直接解决问题，可以省去组合。

使用 kind 为 composite_tool，名称为 gih_user_ 加 1 至 48 个小写字母、数字或下划线。每个步骤指明 tool、inputKey、outputKey，后续步骤用 fromKey 取先前输出。确认 activated 后在下一步查看新名称。撤回任一成员后，依赖它的组合无法继续执行。

skill_draft 和 plugin_proposal 只产生文稿。此插件不运行模型提交的 JS 或 Python。

一次性筛选、汇总或分支计算可查 cap_inspect({"id":"org_manage","depth":"learning"})。check_graph 检查结构和成员，run_graph 才执行。verify 只判断给定条件。组织草图不会启动子代理。

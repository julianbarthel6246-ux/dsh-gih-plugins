> 以下为 rc.1 历史资料。当前统计、接入方式和能力边界见 [README](../README.md) 和 [使用指南](USER_GUIDE.md)。

# 组织知识贡献

当前 81 条资料覆盖 9 个学科。以 knowledge 下 id 为 independent-verification 的条目为格式示例。

- 使用独一的 id 和可搜索的标题或别名。保留条目的类型、所属学科、许可依据、来源和证据等级。
- 分开描述原理、适用条件、不适用情形、失败方式及成本。补一个读者能够判断该不该采用的具体例子。
- 标明哪些结论有直接证据，哪些属于向智能代理迁移的类比。原有 verified 标签由作者填写，资产验证不会核实文献内容。
- related_capabilities 只用存在的目录标识。确认 knowledge/graph.json 的边指向实际条目。引用参考能力不等于已有可执行工具。
- 运行 npm run validate 和 npm run test:dsh。分别用关键词、精确 ID 和相邻条目查询，手工核对来源及反适用条件能否被读到。

可用 node bin/gih-dsh.mjs knowledge --id=independent-verification --json 查看完整条目。

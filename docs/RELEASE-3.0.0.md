# GIH-DSH 3.0.0

你描述任务，模型决定是否用工具、用哪些、怎么组合。这个版本适配 **DeepSeek Harness 0.4.0-rc.2 的 Native 模式**。默认暴露九个 GIH 工具，也可以从一个搜索入口开始。

例如核对成绩表，模型可以只解析一次 CSV，用同一份数据核对总分、统计达标人数。评审方案时，可以查阅同行评审的做法，自行决定是否采用。插件不会自动启动其他代理。

## 从预发布版升级

- 修复 JSON 查询工具的注册错误。支持按字段过滤、排序、投影和限制行数。
- 修正 JSON 结构推断的预检误报。内置的 12 个本地工具都经过 DSH 示例预检与实际调用。
- 改善中文短语检索，补充工具的适用条件和限制。可离线查看内置工具示例。

## 安装

在装有 Git 和 pnpm 的环境中使用独立的 DSH 配置，或在插件发现页刷新[市场索引](https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json)。

```sh
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.0"
dsh --profile headless --dump-config
```

如已安装 v0.2.1 的四个独立插件，请先阅读[迁移说明](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.0/docs/MIGRATION-v0.2.1.md)。旧配置不会自动迁移。此前的版本和标签均保留。

[中文使用指南](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.0/docs/USER_GUIDE.md) · [English](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.0/docs/README.en.md)

验证环境为 Linux、Node.js 24.24.0。五种启动模式使用真实 DSH CLI 与脚本化模型回复。未验证 Windows、PTC 或在线模型的决策效果。

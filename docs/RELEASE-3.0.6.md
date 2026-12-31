# GIH-DSH v3.0.6

**DeepSeek Harness `0.3.0-rc.5` || `0.4.0-rc.2`（Native 模式） · MIT**

让模型自己找到工具、读懂用法，再把本地计算组合起来。

## 这个版本做了什么

`3.0.6` 是一次市场兼容性补丁，不改变任何工具、技能或运行逻辑：

- 修复插件市场安全扫描对 Python 沙箱中 `exec` 内建解析的误报（不再把合法沙箱代码识别成 shell 命令执行）。
- 把 guard 模式回归测试中的敏感路径夹具换为同类的 `~/.ssh/config`，三种 guard 模式的放行/拦截语义保持不变。
- 同步版本号、安装说明、市场索引与发布文档。

`3.0.6` 已发布到 npm：[`@gih-dsh/bundle`](https://www.npmjs.com/package/@gih-dsh/bundle)。现在可以直接按包名安装：

```sh
dsh plugin --profile <你的配置名> add @gih-dsh/bundle
```

如果你已经安装了 `3.0.5`，可以直接升级到 `3.0.6`；功能与接口完全一致。也可以继续用 GitHub 固定标签安装：

```sh
dsh plugin --profile <你的配置名> add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.6"
```

## 第一次了解 GIH-DSH？

- **工具发现**：模型按需查工具的输入、输出与示例，而不是一开始就背下所有工具说明。
- **本地组合**：把已有工具串成可复用的计算流程；可选 12 个本地工具、200 条工具资料。
- **组织方法**：内置 105 种组织形式、50 个机制、40 个反模式、81 篇文章，供模型在规划与评审时参考。
- **可观察**：包含交互式 Inspector、组织行为评测（24/24 场景通过）与真实桌面端单文件网页 A/B 展示。
- **两种入口**：默认 `full` 模式提供 9 个元工具；`single` 模式只先给一个发现入口，让模型自己探索。

在 DSH 插件发现页添加索引即可试用：

```text
https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json
```

更多说明见 [README](../README.md) 与 [文档](USER_GUIDE.md)。

## 验收

- 单元、集成、安全与端到端回归：`88/88` 通过。
- 组织行为评测：`24/24` 场景通过。
- 资产与市场索引校验：通过。
- 适配宿主：DeepSeek Harness `0.3.0-rc.5` 与 `0.4.0-rc.2`。

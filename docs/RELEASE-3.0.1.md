# GIH-DSH 3.0.1

双版本兼容更新：**同时支持 DeepSeek Harness `0.3.0-rc.5` 与 `0.4.0-rc.2` 的 Native 模式**。使用 `0.3.0-rc.5` 的用户无需升级 DSH，保留全部插件功能。

## 本次变更

- 将 `engines.dsh` 扩展为 `0.3.0-rc.5 || 0.4.0-rc.2`，同步更新插件市场索引与兼容检查。
- 将 `@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-llm` 从硬编码 `0.4.0-rc.2` 的 `dependencies` 移至可选 `peerDependencies`，并将 `@deepseek-ai/cordis` 下限调整为 `^4.2.1`，使插件在 `0.3.0-rc.5` 与 `0.4.0-rc.2` 中直接复用宿主运行时提供的依赖。
- CLI 与 SDK 兼容检查同步适配双版本（CLI 动态读取 `package.json` 版本号）。
- CI 流程扩展为同时在 DSH `0.3.0-rc.5` 与 `0.4.0-rc.2` 上运行组件测试、五模式 Headless 离线验证、市场索引校验与安装/卸载回归。

## 安装

在装有 Git 和 pnpm 的环境中使用独立的 DSH 配置，或在插件发现页刷新[市场索引](https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json)。

```sh
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.1"
dsh --profile headless --dump-config
```

也可从本 Release 下载 `gih-dsh-bundle-3.0.1.tgz` 与 `SHA256SUMS` 离线安装。

如已安装 v0.2.1 的四个独立插件，请先阅读[迁移说明](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.1/docs/MIGRATION-v0.2.1.md)。旧配置不会自动迁移。此前的版本和标签均保留。

[中文使用指南](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.1/docs/USER_GUIDE.md) · [English](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.1/docs/README.en.md)

验证环境为 Linux、Node.js 24.24.0，分别针对 DSH `0.3.0-rc.5` 与 `0.4.0-rc.2` 执行完整组件测试、五种启动模式（真实 DSH CLI + 脚本化模型回复）、市场索引校验及安装/卸载检查。未在真实 Windows 桌面环境、PTC 模式或在线模型上验证决策效果。

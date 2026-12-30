# GIH-DSH 3.0.2

原生桌面元数据与插件市场适配优化更新，继续保持 **DeepSeek Harness `0.3.0-rc.5` 与 `0.4.0-rc.2` 双版本兼容（Native 模式）**。

## 本次变更

- 新增包根目录 `icon.svg`、`locale/en.json` 与 `locale/zh-cn.json`，并在 `package.json` 中补充 `dsh.manifestVersion: 1`、`icon` 及对应 `exports` / `files`，支持 DSH 桌面端原生显示插件图标和中英文信息。
- 移除 `package.json` 的 `"private": true`，便于社区插件市场与扫描器正常识别。
- 修复 `src/organization-interface.js` 中残留的 `3.0.0` 硬编码版本号，改为动态读取 `package.json`。
- 增强 CLI（`sdk check-host` 输出双版本兼容矩阵，`doctor` 检查图标与语言包）与 `scripts/validate-assets.js` 清单校验。
- 同步更新迁移说明、README、使用指南与 Windows 升级说明（提醒从 `3.0.0` 升至 `3.0.1+` 时 pnpm 会清理此前由 GIH 带入的共享 SDK 副本）。

## 安装

在装有 Git 和 pnpm 的环境中使用独立的 DSH 配置，或在插件发现页刷新[市场索引](https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json)。

```sh
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.2"
dsh --profile headless --dump-config
```

也可从本 Release 下载 `gih-dsh-bundle-3.0.2.tgz` 与 `SHA256SUMS` 离线安装。

如已安装 v0.2.1 的四个独立插件，请先阅读[迁移说明](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.2/docs/MIGRATION-v0.2.1.md)。旧配置不会自动迁移。此前的版本和标签均保留。

[中文使用指南](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.2/docs/USER_GUIDE.md) · [English](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.2/docs/README.en.md)

验证环境为 Linux、Node.js 24.24.0，分别针对 DSH `0.3.0-rc.5` 与 `0.4.0-rc.2` 执行完整组件测试、五种启动模式（真实 DSH CLI + 脚本化模型回复）、市场索引校验及安装/卸载检查。真实 Windows Desktop profile 上已验证安装、加载、`cap_discover` 能力注册与 10 个内置技能发现；多步在线模型决策效果与 PTC 模式尚未验证。

# GIH-DSH v3.2.1 · 工作模式设置页修复

这是一次只修复设置页渲染、不改变工作方式的小版本更新。升级后，打开 **插件 → GIH-DSH · 工具发现与自主组织 → 设置**，即可在「自主 / 辅助 / 引导」三档之间切换，无需再手工编辑配置。若页面仍显示旧内容，请先完全重启 DSH Desktop 再打开插件详情。

## 修复了什么

- 3.2.0 的客户端把工作模式卡片注册到了 DSH 保留给官方内置设置页的 `plugins.item` 槽位；第三方 bundle 的详情页不会渲染该槽位，所以「设置」页只显示版本信息和组件概况。
- 3.2.1 改用 DSH 按包名键控的 `plugins.bundle.config` 槽位（key 为 `@gih-dsh/bundle`），与 DSH `0.3.0-rc.5`、`0.4.0-rc.2` 的真实客户端槽位契约一致。
- 另一个独立原因是客户端的发布形态：DSH 客户端加载器读取 `exports["./client"]` 指向的文件字节并直接作为浏览器脚本执行，期望它调用 `window.__ModuleLoader__.load({ id, factory })` 注册模块；它不读取 `dsh.client.entry`，也不会在浏览器里转译 ESM。旧包把该导出指向仍含 `import` / `export` / 顶层 `await` 的 `src/client.js`，模块因此从未注册。3.2.1 增加 `npm run build:client`（esbuild）：`src/client.js` 仍作为 Node 测试可读的 ESM 源码，构建产物 `lib/client.js` 是仅依赖 DSH 基线 `react` 的 CommonJS 工厂脚本；`exports["./client"]` 指向它，`lib/` 进入发布包，`prepack` 自动重建。
- 不改变配置语义、默认档位、工具数量、权限边界或模型提示词；已有 `workMode` / 旧配置继续生效。切换后模式作用于下一步或新会话，已经冻结的当前步骤不变。

## 三档模式

| 模式 | `workMode` | 首轮 GIH 工具数 |
|---|---|---:|
| 自主 | `autonomous` | 1（`cap_discover`） |
| 辅助（推荐） | `assisted` | 3（`cap_discover`、`cap_inspect`、`org_manage`） |
| 引导 | `guided` | 9（全部 GIH 元工具） |

## 安装与升级

适用于 DSH `0.3.0-rc.5` 与 `0.4.0-rc.2` 的 Native 工具模式，需要 pnpm。示例使用 headless 配置；桌面版请在 DSH 插件页更新，或确认实际使用的配置名后用内置 CLI 安装。升级前备份原配置。

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.2.1
dsh --profile headless --dump-config
```

确认配置中只有一个 `id: gih-dsh` 节点。离线安装可改用核对过 SHA-256 的 `./gih-dsh-bundle-3.2.1.tgz`。桌面用户升级后如仍看到旧界面，请完全重启 DSH Desktop 并打开插件详情页复核。

回退方案：先卸载当前版本，再安装 `3.2.0` 或上一可用版本；回退后设置页卡片会再次不可见，但通过 `cordis.patch.yml` 设置的 `workMode` 仍然有效。

## 验证范围与边界

- 修改了 `src/client.js` 的槽位注册和 React 导入方式（静态导入），新增 DSH 工厂构建脚本 `scripts/build-client.mjs` 与 `lib/client.js` 产物，并补强客户端控制器 / 槽位生命周期单元测试；涉及注册名 `plugins.bundle.config`、key `@gih-dsh/bundle`、locale `settings.gih`、无 id/order/label、卸载后清理，以及构建产物注册 id、React 导出与真实渲染断言。
- 对照检查了 DSH `0.3.0-rc.5` 与 `0.4.0-rc.2` 的 `plugins.bundle.config` 键控槽位实现；两个版本都只对第三方 bundle 详情页渲染该槽位。
- 已在本机 Windows DSH Desktop `0.4.0-rc.2` 上安装该 3.2.1 本地候选包实测：GIH-DSH 设置页出现「GIH 工作模式」三选一控件；从「引导」切到「辅助」后显示「已保存（新会话生效）」，`cordis.patch.yml` 的 `gih-dsh.config.workMode` 写入 `assisted`。旧版 `0.3.0-rc.5` 以同一模块工厂格式加载官方客户端，并保留相应兼容测试；未在旧版桌面 UI 重复点击验证。
- 全量回归：`npm run verify` 通过——资产校验通过，普通测试 147 通过、1 项仅因未设置 `DSH_CLI_DIR` 而跳过；单独设置 `DSH_CLI_DIR` 指向 DSH `0.4.0-rc.2` 后，该市场校验用例通过；DSH 宿主测试 58/58、行为评测 24/24、类型检查通过。
- 本次不涉及模型评测；不宣称准确率、速度或 token 消耗的改善。

[使用指南](USER_GUIDE.md) · [迁移示例](V3.2_MIGRATION_GUIDE.md) · [问题反馈](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/issues)

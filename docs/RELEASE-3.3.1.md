# GIH-DSH v3.3.1 · 默认与推荐配置更新

v3.3.1 是一次聚焦默认与推荐配置的补丁更新，将新安装的默认配置与界面推荐徽标统一调整为「引导 × 均衡」、首轮能力说明默认开启、受管并发上限默认 `10`，不改变核心权限边界、工具契约或旧配置兼容优先级。

## 变更内容

- **工作模式默认与推荐统一为 `guided`（引导）**：设置页卡片的「推荐」徽标及中英文元数据由「辅助 (`assisted`)」移至「引导 (`guided`)」，与新安装默认档位保持一致。
- **首轮能力说明（`orientation`）默认改为 `on`（开启）**：设置页默认显示 `开启 (on)`；同时保留旧用户安全边界——若旧配置仅显式设置了 `enableProactiveHints: false`（未显式设置 `orientation: "on"`）或 `injectL0Overview: false`，仍继续保持静默。
- **受管并发上限（`maxManagedConcurrent`）默认改为 `10`**：允许范围保持 `0–16` 整数（含顾问，不含根 Agent），仍严格受宿主真实并发上限与写冲突规则约束。
- **其余默认项保持不变**：`resourcePreference: "balanced"`（均衡）、`externalSuggestions: "onDemand"`（按需）、`advisorSuggestions: "onDemand"`（按需）、`diagnostics: "summary"`（摘要，仅内存）。
- 重建浏览器端客户端产物 `lib/client.js`，同步测试与中英文文档。

## 安装、升级与回退

适用 DeepSeek Harness `0.3.0-rc.5`（Cordis `4.2.1`）与 `0.4.0-rc.2`（Cordis `4.3.0`）的 Native 工具模式（以 `headless` 配置为例）：

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.3.1
dsh --profile headless --dump-config
```

确认配置中仅出现一次 `- id: gih-dsh` 后打开新会话；桌面版升级后若设置页仍显示旧界面，请完全重启 DSH Desktop。

如需回退至 `3.3.0`：

```sh
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add @gih-dsh/bundle@3.3.0
```

## 验证范围

- `npm run build:client && git diff --exit-code -- lib/client.js`（零漂移）
- 双宿主（DSH `0.3.0-rc.5` / Cordis `4.2.1` 与 DSH `0.4.0-rc.2` / Cordis `4.3.0`）全量 `npm run verify`、外部夹具、`probe33`（15 组合重启读回与卸载）、`test:headless`、`check:market --require-commit-verify` 及 `3.3.0 -> 3.3.1 -> 3.3.0` 升级回退。
- Microsoft Edge 无头浏览器加载构建产物 `lib/client.js`，验证「引导」推荐徽标、默认 `orientation: on`、默认 `maxManagedConcurrent: 10` 及全部交互状态。
- 本版本不宣称速度、准确率或费用改善。

[v3.3.0 版本说明](RELEASE-3.3.0.md) · [使用指南](USER_GUIDE.md) · [问题反馈](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/issues)

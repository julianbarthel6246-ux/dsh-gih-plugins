# GIH-DSH 3.0.3

更积极的主动能力提示更新，并收录真实桌面端 **「鹈鹕骑自行车单文件网页」A/B 对比案例**。继续保持 **DeepSeek Harness `0.3.0-rc.5` 与 `0.4.0-rc.2` 双版本兼容（Native 模式）**。

## 本次变更

- **更积极地触发 GIH（无需在提示词里显式写「使用GIH插件」）**：
  - 默认 `cordis.patch.yml` 开启 `enableProactiveHints: true`（`gih-minimal` / `gih-strict-enterprise` 仍保持关闭）。
  - `agent/pre-step` 按每轮最新用户消息去重注入提示，避免在工具循环步骤中重复刷屏。
  - 升级 `L0_ENVIRONMENT_OVERVIEW` 与 `CapabilityAwareness.suggestForContext()`：面对多步骤开发、网页/视觉创作、数据分析、方案评审或验证任务时，优先推荐已绑定能力，未命中时提供默认 GIH 工作流建议（`cap_discover` / `org_knowledge_query` / `ctx_manage`）；简单单步问答（如 `hi`）仍可直接作答。
  - 优化 `cap_discover`、`org_knowledge_query`、`ctx_manage`、`exp_query`、`exp_record` 工具描述与 `gih-direct-solving-first` 技能指引（不改变参数与返回契约）。
- **新增真实桌面端实测对比案例**：
  - 收录 [`examples/showcase/pelican-bicycle/`](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.3/examples/showcase/pelican-bicycle/README.md)：同模型（`DeepSeek-V4.1-Flash Max`）生成 `baseline.html`（45.7 KB / 1,015 行）与 `with-gih.html`（68.1 KB / 1,670 行，双骨逆运动学踩踏 + Web Audio 合成双响车铃 + 容器查询与子动画暂停修复），如实披露耗时与 token 成本。

## 安装

在装有 Git 和 pnpm 的环境中使用独立的 DSH 配置，或在插件发现页刷新[市场索引](https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json)。

```sh
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.3"
dsh --profile headless --dump-config
```

也可从本 Release 下载 `gih-dsh-bundle-3.0.3.tgz` 与 `SHA256SUMS` 离线安装。

[对比案例](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.3/examples/showcase/pelican-bicycle/README.md) · [中文使用指南](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.3/docs/USER_GUIDE.md) · [English](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/blob/v3.0.3/docs/README.en.md)

验证环境为 Linux、Node.js 24.24.0，分别针对 DSH `0.3.0-rc.5` 与 `0.4.0-rc.2` 执行完整组件测试、五种启动模式（真实 DSH CLI + 脚本化模型回复）、市场索引校验及安装/卸载检查。真实 Windows Desktop profile 上已验证安装、加载、`cap_discover` 与 10 个内置技能发现，以及本次鹈鹕骑行单次对比实测；多步在线模型决策效果的统计评估与 PTC 模式尚未完成。

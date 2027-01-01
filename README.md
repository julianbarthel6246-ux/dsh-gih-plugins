# GIH-DSH

**你描述任务，模型决定是否用工具、用哪些、怎么组合。**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 社区插件 · [3.0.6 正式版](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/releases/tag/v3.0.6) · [English](docs/README.en.md) · [安装](#安装) · [使用指南](docs/USER_GUIDE.md) · [MIT](LICENSE)

GIH-DSH 是 DeepSeek Harness 的工具发现与组合插件。遇到陌生工具，模型可以查阅输入要求、返回值和调用示例。它可以直接回答，也可以按需启用工具，把几步本地计算连起来。你无需为每种任务预先写好流程。

如果你想观察模型怎样自己寻找工具，可以用 [`single` 模式](#选择模型最先看到的工具)。此时插件最初只提供一个搜索入口。默认的 `full` 模式会直接提供九个工具。两种模式都保留 DSH 原有的工具和权限设置。

## 实测对比案例：鹈鹕骑自行车单文件网页

同一模型（`DeepSeek-V4.1-Flash Max` · 标准模式）与相同核心任务下，真实 Windows 桌面端 A/B 对比（单次实测观察，非基准评测）：

| 无 GIH 基线版 | 使用 GIH 版 |
|---|---|
| ![无 GIH 基线版：复古海岸骑行海报](examples/showcase/pelican-bicycle/baseline.png) | ![使用 GIH 版：杂志封面式骑行海报](examples/showcase/pelican-bicycle/with-gih.png) |

| 维度 | 无 GIH（[`baseline.html`](examples/showcase/pelican-bicycle/baseline.html)） | 使用 GIH（[`with-gih.html`](examples/showcase/pelican-bicycle/with-gih.html)） |
|---|---|---|
| 体积 / 行数 | `45.7 KB` / `1,015` 行 | **`68.1 KB` / `1,670` 行** |
| 骑行运动 | CSS 静态腿部 + 海风摆动 | **双骨逆运动学（`solveLeg`）+ `requestAnimationFrame`** 联动踩踏 |
| 交互与音效 | 1 个 CSS 海风开关 | **Web Audio API 合成双响车铃** + 摇铃波纹 + 完整暂停/继续（含子动画） |
| 响应式与自检 | 基础媒体查询；修开关与接缝 | **`cqw` 容器查询 + `prefers-reduced-motion`**；修复文案尾羽重叠与微光/水尘暂停问题 |
| 耗时 / 费用 | `9 分 53 秒` · `37 步` · `¥0.8706` | `17 分 7 秒` · `64 步` · `¥1.558` |

[查看完整对比说明与离线 HTML 文件 →](examples/showcase/pelican-bicycle/README.md)

## 模型还能怎样使用它

**第一次用一个新工具。** 假设你注册了一个新工具，用来统计最长单词的长度和并列个数。它只接收单词数组，而用户给的是整段文本。模型可以查阅接口，把现有的分词工具接在它前面，将这两步保存为可复用的组合。输入 `red blue gold`，它会返回最大长度 4，并列数量 2。开发者撤回工具或变更接口后，旧组合会停止并报告原因。这个统计工具是[测试中临时注册的示例](tests/dsh/rc2.test.js)。

**借鉴一种组织方法。** 评审方案时，模型可以查“同行评审”，看看独立评阅如何减少相互影响，或者怎样保留少数意见。如果任务是一起改稿，它也可以跳过这套做法。组织资料只提供参考，保存一张分工草图不会自动启动其他代理。

可在源码目录中离线试搜。下列命令只查询插件内置工具和参考资料，不连接你的 DSH 会话。

```sh
node bin/gih-dsh.mjs discover 同行评审 --limit=3
node bin/gih-dsh.mjs inspect gih_json_query --depth=learning
```

## 安装

本版适配 **DSH `0.3.0-rc.5` 与 `0.4.0-rc.2` 的 Native 工具模式**（无需升级 DSH `0.3.0-rc.5`）。插件已发布到 npm，推荐直接按包名安装（需要 pnpm，不需要 Git）：

```sh
dsh plugin --profile headless add @gih-dsh/bundle
dsh --profile headless --dump-config
```

首次试用建议使用独立的 DSH 配置。也可以从 GitHub 固定标签安装（需要 Git 和 pnpm）：

```sh
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.6"
```

本版 npm 包：[`@gih-dsh/bundle@3.0.6`](https://www.npmjs.com/package/@gih-dsh/bundle)。

确认配置中只有一个 `id: gih-dsh` 节点。若使用其他配置，请替换 `headless`。也可以在 DSH 的插件发现页面添加以下索引，已订阅的用户直接刷新即可。

```text
https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json
```

卸载时运行 `dsh plugin --profile headless remove @gih-dsh/bundle`。

**还在用 v0.2.1？** 新版改为一个工具组合插件。旧版的副作用防护、预算制动、文件监视和遥测功能不会自动迁移，已安装的旧包也会保留。请先看[迁移说明](docs/MIGRATION-v0.2.1.md)。

## 选择模型最先看到的工具

要试单入口，把[这段配置](profiles/gih-single.patch.yml)合并到当前 profile 的 `cordis.patch.yml`，重新加载即可。

```yaml
- id: gih-dsh
  config:
    bootstrapMode: single
    lazyBootstrap: true
    registerSkills: false
```

| 模式 | 首轮 GIH 工具数 | 模型可以从哪里开始 |
|---|---:|---|
| `single` | 1 | 用 `cap_discover` 搜索，传入 `openManager: true` 可在下一步打开管理入口 |
| `dual` | 2 | 直接使用搜索和管理入口 |
| `minimal` | 3 | 还可用 `cap_inspect` 查看工具详情 |
| `full`（默认） | 9 | 同时提供预检、组织知识、工具创建、上下文和经验读写 |
| `off` | 0 | 关闭 GIH 插件工具 |

这些数字只统计 GIH 的初始工具声明。新启用的工具从下一步开始可用。模型可以通过 `org_manage` 的 `shed` 操作收回当前代理选用的工具。在 `single` 下，管理入口也会随之关闭。历史和记忆仍然保留。

## 可用范围

- **工具**　内置 12 个可选本地工具。另有 200 条工具资料供检索，只有已接入并获授权的工具才能调用。Native 计算图支持 8 种操作，成员限于当前代理已启用、当前步骤可见的本地计算工具。
- **组织知识**　可查询 105 种组织形式、50 个机制、40 个反模式和 81 篇文章。另有 30 项操作映射，分别标明插件接口、仅限 SDK、待核实的宿主能力或无需工具。支持中文检索，部分正文为英文。
- **核验**　参数预检不会运行目标计算。断言只检查写出的条件。例如断言总分正确并不能证明筛选计数正确，各项结论需要分别核对。

[架构](docs/ARCHITECTURE.md) · [执行边界](docs/SECURITY.md) · [资料来源](research/INDEX.md) · [参与开发](CONTRIBUTING.md)

## 设计想法与反馈

GIH 取自 General Intelligence Harness。我们做这个插件，想看看模型面对一组陌生工具时，能否靠接口说明、可运行的示例和失败反馈，自己摸索出合适的用法。

第一次碰到陌生工具时，哪条说明帮到了模型？它在哪一步卡住了？欢迎[分享一次尝试](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/issues/new?template=org_behavior_showcase.md)。请省略密钥、私人路径和原始会话。

<details>
<summary>从源码运行验证</summary>

在含锁文件的仓库根目录运行。已验证环境为 Linux x64、Node.js 24.24.0、DSH `0.3.0-rc.5`（Cordis 4.2.1）与 DSH `0.4.0-rc.2`（Cordis 4.3.0）。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
node bin/gih-dsh.mjs knowledge 同行评审 --layer=form --limit=1 --json
npm install --prefix ../gih-test-cli-03 --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.3.0-rc.5
npm run test:headless -- ../gih-test-cli-03/node_modules/@deepseek-ai/dsh/lib/bin.js
npm run check:market -- ../gih-test-cli-03
npm install --prefix ../gih-test-cli-04 --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.4.0-rc.2
npm run test:headless -- ../gih-test-cli-04/node_modules/@deepseek-ai/dsh/lib/bin.js
npm run check:market -- ../gih-test-cli-04
node scripts/probe.mjs
```

首次安装需要 npm 仓库或完整缓存。五种模式的命令行测试通过脚本提供模型回复，能检查接口是否可用。真实 Windows Desktop profile 上已验证安装、加载、`cap_discover` 能力注册与 10 个内置技能发现；多步在线模型决策效果和 PTC 模式尚未验证。

`npm run bench` 测量独立 SDK 的初始化和检索。不同模式的声明大小不能直接换算为模型费用。`npm run export` 在 exports 下生成 JSONL、CSV 和 GraphML，安装 python3 后还会生成 SQLite。

</details>

## 插件市场收录授权

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information on the site.

# GIH-DSH

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 社区插件 · 3.0.0-rc.2 · [English](docs/README.en.md) · [使用指南](docs/USER_GUIDE.md) · [MIT](LICENSE)

让模型按需发现工具、阅读接口示例、组合本地计算，也保留直接回答的自由。支持 DSH `0.4.0-rc.2` 的 Native 工具模式，已在 Linux 与 Node.js 24.24.0 上验证。

## 安装

在 DSH 的插件发现页面添加以下市场索引。已订阅该地址的用户可以刷新索引。

```text
https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json
```

也可以用 CLI 安装到 headless 配置。切换到其他配置时请替换 profile 名称。若列表只显示稳定版，请使用下面的固定版本命令。

```sh
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.0-rc.2"
dsh --profile headless --dump-config
```

确认输出中只有一个 `id: gih-dsh` 节点。卸载可运行 `dsh plugin --profile headless remove @gih-dsh/bundle`。

**从 v0.2.1 迁移**　原先的四个运行时插件已从当前市场索引移除。新包的接口与用途有变化，不会自动卸载旧包，也不会接管旧版的副作用防护、预算制动、文件监视和遥测配置。建议先用独立 profile 试用。旧配置和迁移说明见 [版本迁移](docs/MIGRATION-v0.2.1.md)。

## 能力与使用范围

给 DeepSeek Harness 的 Native 工具插件。模型可以直接回答，也可以按需要寻找工具、读例子、尝试组合、记录经验或撤回临时配置。插件不按任务类型指定角色或流程。适合在独立配置中试用，通过 GitHub 分发。

## 从一个入口开始

在随包 bundle 已加载的 DSH profile 补丁中合并下面的设置。完整接入命令见 [使用指南](docs/USER_GUIDE.md)。保留兼容默认值 full，建议首次试用 single。只需复制 [单入口配置](profiles/gih-single.patch.yml) 的内容一次。

```yaml
- id: gih-dsh
  config:
    bootstrapMode: single
    lazyBootstrap: true
    registerSkills: false
```

| bootstrapMode | 首轮 GIH 工具 | 用法 |
|---|---:|---|
| off | 0 | 不挂载插件工具 |
| single | 1 | cap_discover，传 openManager=true 后下一步出现 org_manage |
| dual | 2 | 直接提供发现和管理 |
| minimal | 3 | 另有 cap_inspect |
| full | 9 | 再加预检、知识、创建、上下文和经验读写 |

这些数字只数 GIH 声明。DSH 还有自己的工具与提示。插件默认延迟加载目录，独立 SDK 保留原初始化行为。未显式配置时，minimal 和 full 还会注册 Skills。可选工具激活后在下一次工具快照中生效。single 在 shed 后恢复为一个入口。

## 试一条有实际输出的路径

从 `cap_discover` 请求打开管理入口，按需激活 `cap_inspect`。用 `{"id":"org_manage","depth":"learning"}` 读取 `capability.learning`，其中包括当前的图语法与可重放示例。示例从 CSV 取分数，筛选 80 分以上的记录并求和，结果为 90。自动检查见 `tests/dsh/host.test.js` 的最后一个用例。更复杂的两分支调用见使用指南。

- 200 项开放目录记录仅供参考。插件另有 12 个内置可选本地工具。运行时提供方仍需受信任维护者配置。
- 组织知识含 81 篇文章、105 种组织形式、50 个机制、30 项操作映射和 40 个反模式。可用 `org_knowledge_query` 查询中文别名。操作映射中有 15 项指向 GIH 接口，5 项仅在 SDK，9 项宿主能力待核实，1 项无需工具。
- `activate_org` 应用组织图，返回 `plan_applied` 和零个已启动代理。真正执行本地计算请用 `run_graph` 或直接调用已声明的工具。SDK 有 14 种算子，Native 接口开放其中 8 种。见 [架构和边界](docs/ARCHITECTURE.md)。
- `cap_dry_run` 和 `check_graph` 都不执行目标计算。通过断言仅说明条件成立。撤回可选工具不会销毁插件、清空记忆或逆转外部动作。详见 [使用边界](docs/SECURITY.md)。

## 开发者复核

从含锁文件的源码根目录运行。测试基线为 Linux x64、Node.js 24.24.0、Cordis 4.3.0、DSH 0.4.0-rc.2。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
node bin/gih-dsh.mjs knowledge 同行评审 --layer=form --limit=1 --json
npm install --prefix ../gih-test-cli --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.4.0-rc.2
npm run test:headless -- ../gih-test-cli/node_modules/@deepseek-ai/dsh/lib/bin.js
npm run check:market -- ../gih-test-cli
node scripts/probe.mjs
```

首次取依赖需要 npm 仓库或完整缓存。headless 在临时目录打包、安装并按五种配置运行官方 CLI，模型回复来自脚本。市场索引检查使用单独安装的 DSH CLI 依赖。最后一条命令对照各档工具声明与实际可见性。自动化通过未覆盖真实模型的选择能力、Windows 或 PTC。

`npm run bench` 是独立 SDK 的表格投影与计时，不能给出五档 DSH 的性能差异。`npm run export` 刷新 exports 下的 JSONL、CSV 和 GraphML，有 python3 时还会生成 SQLite。参考资料的来源和局限见 [研究索引](research/INDEX.md)。

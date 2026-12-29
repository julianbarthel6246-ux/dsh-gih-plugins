<p align="center">
  <img src="./assets/banner.svg" alt="dsh-gih-plugins — DeepSeek Harness 独立运行时插件集" width="100%" />
</p>

<p align="center">
  <strong>让智能获得更多可能性，而不是规定智能应该如何运行。</strong>
</p>

<p align="center">
  <a href="https://github.com/julianbarthel6246-ux/dsh-gih-plugins/actions/workflows/ci.yml"><img src="https://github.com/julianbarthel6246-ux/dsh-gih-plugins/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/julianbarthel6246-ux/dsh-gih-plugins/releases"><img src="https://img.shields.io/badge/release-v0.2.1-38bdf8" alt="Release v0.2.1" /></a>
  <img src="https://img.shields.io/badge/dsh-%3E%3D0.3.0--rc.4%20%3C0.5.0-818cf8" alt="DSH Compatibility" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-34d399" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong> · <a href="./ARCHITECTURE.md">架构设计</a> · <a href="./CITATIONS.md">核验文献</a> · <a href="./CHANGELOG.md">更新日志</a>
</p>

---

`dsh-gih-plugins` 是一组面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh 0.3.0-rc.4` / Cordis `4.2.1`）的 **4 个严格独立、可组合、可替换、可随时卸载的运行时插件**，提炼自通用智能底座（General Intelligence Harness, GIH）实证研究。

- **零提示词 Skill、零强加认知流** — 不改写你的工作习惯，不灌输繁琐的规划仪式。
- **健康轮次严格零 Token 开销** — 正常执行时完全静默，仅在真实故障、预算阈值或模型主动监听触发时介入。
- **插件间零耦合** — 可任选单个、组合或全部安装，彼此独立编译、运行、开关与卸载。
- **卸载与回放安全** — 全部持久化记录均使用 `appendPluginRecord(..., { ignorable: true })`，卸载后历史会话日志依然 100% 可回放。

---

## 4 个独立插件一览

| 插件包 | 解决的核心问题 | 使用的 DSH 运行时钩子 | 健康轮次开销 | 卸载回放安全 |
| --- | --- | --- | --- | --- |
| [`dsh-plugin-gih-side-effect-guard`](./packages/dsh-plugin-gih-side-effect-guard) | 以三态追踪副作用工具调用（`CONFIRMED_APPLIED` / `CONFIRMED_NOT_APPLIED` / `UNKNOWN_OR_PARTIAL`），在超时/中止后通过单调护栏拦截盲目重试，并给出明确的状态核对恢复路径 | `ctx.tools.guard()`、`tools/post-execute`、`tools/result` | **0 tokens**（仅在 `UNKNOWN_OR_PARTIAL` 时追加 1 条精简提示） | 回放安全 |
| [`dsh-plugin-gih-compute-brake`](./packages/dsh-plugin-gih-compute-brake) | 捕获*非完全相同*的停滞模式（异参连续失败、停滞 A↔B 震荡、同文件编辑抖动），执行外部 BATS 步数/工具/Token/推理预算上限，并防护静默模型漂移 | `session/event`、`tools/post-execute`、`agent/pre-step` | **0 tokens**（软阈值仅发 1 条事实提示；硬上限干净拒绝） | 回放安全 |
| [`dsh-plugin-gih-perception`](./packages/dsh-plugin-gih-perception) | 提供模型可控的工作区文件/Glob 变更监听（`gih_watch` / `gih_unwatch`），仅发送无正文的纯结构增量（sha、行数变化）+ 可选外部不可信工具来源标注 | `ctx.tools.register()`、`agent/pre-step`、`tools/post-execute` | **空闲 0 tokens**（永不内联文件内容防注入） | 回放安全 |
| [`dsh-plugin-gih-telemetry`](./packages/dsh-plugin-gih-telemetry) | 100% 被动 A/B 消融遥测，记录真实技能读取、去重插件干预、服务模型、分离 Token/推理计数、健康零开销比，支持 CQRS 投影与 JSONL 导出 | `tools/result`、`session/event`、`sessionProjections` | **严格 0 tokens、0 工具注册、0 提示词修改** | 回放安全 |

---

## 安装与实验评估

### 方式一：DeepSeek Harness 插件市场一键发现（推荐）

本仓库内置通过官方 `@deepseek-ai/dsh-plugin-market-index` CI 校验的原生 **Format-1 插件市场索引**（[`market/index.json`](./market/index.json)）。

在 DeepSeek Harness Web 界面的 **插件 → 发现（Discover）→ 添加索引** 中填入：

```text
https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json
```

即可看到全部 4 个带中英文说明、矢量图标与锁定提交哈希的独立插件，支持按需单选安装或随时卸载。

### 方式二：CLI 按需单独安装

只安装你需要的单个或多个插件到指定 profile：

```bash
# 从本地目录单独安装任意插件
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-side-effect-guard
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-compute-brake
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-perception
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-telemetry

# 或直接通过 Git 锁定提交安装单个插件
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#<commit-sha>&path:/packages/dsh-plugin-gih-side-effect-guard"

# 随时干净卸载（不影响历史会话回放）
dsh plugin --profile headless remove dsh-plugin-gih-side-effect-guard
```

### 方式三：通过 `--patch` 做配对 ON/OFF A/B 消融实验

安装插件后，可直接使用 [`patches/`](./patches/) 下的纯静态声明式 YAML 覆盖文件（**零 `!!js` 标签**），无需修改 profile 配置即可按次开关：

```bash
# H0 基线（关闭全部 4 个已安装插件）
dsh headless --json --patch ./patches/all-off.yml "运行测试并修复失败用例"

# 单插件隔离实验
dsh headless --json --patch ./patches/guard-only.yml "运行测试并修复失败用例"
dsh headless --json --patch ./patches/brake-only.yml "运行测试并修复失败用例"
dsh headless --json --patch ./patches/perception-only.yml "运行测试并修复失败用例"
dsh headless --json --patch ./patches/telemetry-only.yml "运行测试并修复失败用例"

# 全部开启
dsh headless --json --patch ./patches/all-on.yml "运行测试并修复失败用例"
```

外部评测脚本在 `gih-telemetry` 导出的 JSONL 行上补充 `taskId` 以及 `passed`（布尔值）或 `score`（数值）后，即可运行配对对比：

```bash
node scripts/compare-ab-runs.mjs --off ./off.jsonl --on ./on.jsonl
```

脚本会自动校验两侧 `served_model` 一致性，并给出 `RETAIN`（保留）、`GRADUATION_CANDIDATE`（可毕业卸载）、`REGRESS`（回退）、`INVALID_MODEL_DRIFT` 或 `INCONCLUSIVE` 结论。

---

## 为什么只做这 4 个？（不重复造轮子）

动手编码前，我们对 `dsh 0.3.0-rc.4` 内置的全部 `@deepseek-ai/*` 包做了源码审计，刻意避开 DSH 已做好的部分：

- **完全相同工具调用防重** → 已内置 `@deepseek-ai/dsh-repeat-tool-reminder`（`gih-compute-brake` 专注补齐*不同参数/工具*的连续失败、停滞震荡、同文件编辑抖动与硬预算）。
- **文件先读后改与防覆盖** → 已内置 `@deepseek-ai/dsh-fs-observation-policy`（`gih-side-effect-guard` 专注超时/中止后的三态副作用锁）。
- **超长输出溢写、历史裁剪、上下文压缩与 Token 计量** → 已内置 `@deepseek-ai/dsh-spill*`、`@deepseek-ai/dsh-compaction-*` 与 `@deepseek-ai/dsh-token-meter`。
- **跨会话检索** → 已内置 `@deepseek-ai/dsh-experimental-session-search`。
- **事前静态/动态模型路由** → 刻意不做；实证基准显示 0/14 动态路由器跑赢同成本双模型随机基线（[`arXiv:2610.02762`](./CITATIONS.md)）。

---

## 诚实边界与退役原则

- **当前已验证内容**：全部 4 个插件均通过单元测试、真实 `@deepseek-ai/cordis@4.2.1` + `@deepseek-ai/dsh-*@0.3.0-rc.4` 集成与故障注入测试（含真实 `AgentLoop` 队列清理）、6 组实机 `dsh headless --patch ... --dump-config` 组合验证，以及官方 Format-1 市场索引校验。
- **仍需实测的内容**：具体业务仓库与模型家族上的真实端到端增益，必须通过配对 `--patch` A/B 实验检验，而非由单元测试外推。
- **为被更强智能超越并卸载而设计**：当更强模型在 `all-off.yml` 下已接近上限（`GRADUATION_CANDIDATE`），或某个插件增加成本却无统计显著收益（`REGRESS`），请果断关闭或卸载它（[`CITATIONS.md`](./CITATIONS.md)）。

---

## 本地开发与校验

```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
pnpm test
pnpm run verify
```

## 许可证

MIT — 详见 [LICENSE](./LICENSE)。

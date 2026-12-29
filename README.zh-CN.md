# dsh-gih-plugins

> **让智能获得更多可能性，而不是规定智能应该如何运行。**

[English README](./README.md) | [架构设计](./ARCHITECTURE.md) | [核验文献](./CITATIONS.md) | [贡献指南](./CONTRIBUTING.md)

`dsh-gih-plugins` 是一组面向 **DeepSeek Harness (`dsh 0.3.0-rc.4` / Cordis `4.2.1`)** 的 **4 个严格独立、可组合、可替换、可卸载的运行时插件**，源自通用智能底座（GIH）实证研究。

本仓库**不包含任何提示词 Skill**、**不强加统一认知工作流**、**插件间零运行时依赖**。每个插件只提供一个明确的运行时能力或实验观测仪器，在健康轮次上保持**零额外 Token 开销**，并支持通过 `--patch` 一键开关或直接卸载且不破坏历史会话回放。

---

## 4 个独立插件一览

| 包名 | 为 DeepSeek Harness 补充的核心能力 | 健康轮次 Token 开销 | 卸载与回放安全 |
| --- | --- | --- | --- |
| [`dsh-plugin-gih-side-effect-guard`](./packages/dsh-plugin-gih-side-effect-guard) | 副作用三态追踪（`CONFIRMED_APPLIED` / `CONFIRMED_NOT_APPLIED` / `UNKNOWN_OR_PARTIAL`），通过单调 `ctx.tools.guard()` 拦截盲目重复重试并给出结构化合规恢复路径 | **0 tokens**（仅在 `UNKNOWN_OR_PARTIAL` 时追加 1 条精简提示） | `appendPluginRecord`（`ignorable: true`） |
| [`dsh-plugin-gih-compute-brake`](./packages/dsh-plugin-gih-compute-brake) | 非完全相同停滞检测（连续异参失败、A↔B 震荡、同文件反复编辑）、外部 BATS 预算上限（步数/工具数/总 Token/推理 Token）及 `served_model` 漂移拦截 | **0 tokens**（软阈值仅发 1 条事实提示；硬上限由 `agent/pre-step` 干净拦截） | `appendPluginRecord`（`ignorable: true`） |
| [`dsh-plugin-gih-perception`](./packages/dsh-plugin-gih-perception) | 模型可控的工作区文件/Glob 监听（`gih_watch` / `gih_unwatch`），仅在变更时输出**无正文的纯结构增量**（sha、行数变化）+ 可选外部不可信工具来源边界标注 | **空闲 0 tokens**（无变更 0 注入；永不内联文件内容防注入） | `appendPluginRecord`（`ignorable: true`） |
| [`dsh-plugin-gih-telemetry`](./packages/dsh-plugin-gih-telemetry) | 100% 被动、零 Token 的 A/B 消融与干预遥测（`verifiedSkillReads`、插件干预计数、`servedModels`、分离 Token/推理计数、`healthyZeroOverheadRatio`、CQRS 投影与 JSONL 导出） | **严格 0 tokens、0 工具注册、0 提示词修改** | `appendPluginRecord`（`ignorable: true`） |

---

## 为什么不重复造轮子（DSH 0.3.0-rc.4 已内置能力）

在编写代码前，我们源码审计了 `dsh 0.3.0-rc.4` 内置的全部 `@deepseek-ai/*` 包。以下能力 DSH 已原生完善，本仓库**绝不重复实现**：

- **完全相同工具调用防重**：已内置 `@deepseek-ai/dsh-repeat-tool-reminder`（`gih-compute-brake` 专门补齐*不同参数/工具*的连续失败、A↔B 震荡与同文件编辑抖动）。
- **文件先读后改与防覆盖**：已内置 `@deepseek-ai/dsh-fs-observation-policy`（`gih-side-effect-guard` 专注超时/中止后的三态副作用锁）。
- **超长输出溢写、历史裁剪、上下文压缩与 Token 计量**：已内置 `@deepseek-ai/dsh-spill*`、`@deepseek-ai/dsh-compaction-*`、`@deepseek-ai/dsh-token-meter`。
- **跨会话检索**：已内置 `@deepseek-ai/dsh-experimental-session-search`。
- **事前静态/动态模型路由**：刻意不做——实证研究显示 0/14 商用/开源动态路由器跑赢双模型随机二分基线（`arXiv:2610.02762`）。

---

## 快速开始

### 1. 单独安装任意插件

```bash
# 按需安装单个插件到指定 profile
dsh plugin --profile headless add dsh-plugin-gih-side-effect-guard

# 或从本地绝对路径安装
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-compute-brake

# 随时干净卸载（不影响历史会话日志回放）
dsh plugin --profile headless remove dsh-plugin-gih-side-effect-guard
```

### 2. 使用 `--patch` 做配对 A/B 消融实验（无需修改 Profile 配置）

完成步骤 1 安装所需插件后，可直接使用 [`patches/`](./patches/) 下的纯静态声明式 YAML 覆盖文件（**零 `!!js` 标签**），在不改动 profile 配置的前提下按次开关已安装插件：

```bash
# H0 基线（关闭全部 4 个已安装插件）
dsh headless --json --patch ./patches/all-off.yml "运行测试并修复失败用例"

# 单插件隔离实验
dsh headless --json --patch ./patches/guard-only.yml "运行测试并修复失败用例"
dsh headless --json --patch ./patches/brake-only.yml "运行测试并修复失败用例"

# 对比配对 ON/OFF JSONL 数据（由外部评测脚本在 gih-telemetry 输出行上补充 taskId 与 passed/score）
node scripts/compare-ab-runs.mjs --off ./off.jsonl --on ./on.jsonl
```

### 3. 本地构建、类型检查与全量测试

```bash
pnpm install
pnpm run build
pnpm run typecheck
pnpm test
pnpm run verify
```

---

## 诚实边界与退役原则

- **当前验证级别**：全部 4 个插件均通过单元测试、真实 `@deepseek-ai/cordis@4.2.1` + `@deepseek-ai/dsh-*@0.3.0-rc.4` 集成测试、故障注入测试及 `dsh headless --patch ... --dump-config` 实机组合验证。跨真实代码库与多模型家族的线上增益，需通过 `--patch` 配对 A/B 实验持续检验。
- **为被智能超越并卸载而设计**：当更强模型在 `all-off.yml` 下已接近上限（`GRADUATION_CANDIDATE`），或插件引入成本却无统计显著增益（`REGRESS`），请直接关闭或卸载对应插件。

## 许可证

MIT — 详见 [LICENSE](./LICENSE)。

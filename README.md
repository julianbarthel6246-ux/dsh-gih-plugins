<div align="center">

<img src="icon.svg" width="64" height="64" alt="GIH-DSH Logo" />

# GIH-DSH

**给 DeepSeek Harness 装上一层懂分寸的协作与执行底座**

把判断权留给模型，把冲突拦截、子任务关联和状态留痕交给运行时。

[![npm](https://img.shields.io/npm/v/%40gih-dsh%2Fbundle?color=2563eb&label=npm)](https://www.npmjs.com/package/@gih-dsh/bundle)
[![Release](https://img.shields.io/github/v/release/julianbarthel6246-ux/dsh-gih-plugins?color=0ea5e9&label=release)](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/releases)
[![CI](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/actions/workflows/ci.yml)
![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.5%20%7C%200.4.0--rc.2-10b981)
![Node](https://img.shields.io/badge/node-24%2B-339933)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

[快速安装](#快速安装) · [架构一览](#它是怎么工作的) · [实测案例](#实测对比骑自行车的鹈鹕) · [使用指南](docs/USER_GUIDE.md) · [English](docs/README.en.md) · [v3.4.0 更新说明](docs/RELEASE-3.4.0.md)

</div>

---

## 为什么做 GIH-DSH？

遇到简单问题，模型直接回答就好。但到了跨多个文件、要查新工具、要派子代理并行干活、还要独立复核结果的复杂任务，光靠一段长 prompt 往往不够用：

- **两个子代理同时跑，谁是谁？** 原生事件里没有直接回传父调用标识，靠描述或到达顺序猜很容易串线。
- **多个步骤改同一个文件，会不会互相覆盖？** 等文件被改坏再回头排查，不如在准入阶段就把冲突拦住。
- **任务拉得很长，上下文压缩后忘了约束怎么办？** 重复报错三次还在原地打转时，需要一条克制、准确的提醒。
- **装了一堆别的插件，会不会打架？** 如果有人先占了同名工具，让出位置、继续干活才是好邻居。

GIH-DSH 的想法很朴素：**不强迫模型先调什么工具，也不替它做决定。** 该直答就直答；真需要发现能力、并行协作、防写冲突或复查状态时，它就在 DSH 原生管线里稳稳接住。

---

## 它是怎么工作的

```mermaid
flowchart LR
  subgraph Model["模型自主层"]
    Direct["直接完成（0 次 GIH 调用）"]
    Tools["按需调用（1 / 3 / 9 个入口）"]
  end

  subgraph Runtime["DSH 原生执行层（v3.4）"]
    Gate["四阶段准入：pre-execute → guard → execute → result"]
    ALS["AsyncLocalStorage 子代理精确绑定"]
    Signals["gih:runtime 有界提醒（≤320B / ≤2 条）"]
    Status["/gih-status 人类诊断命令"]
  end

  subgraph Peers["第三方插件"]
    Rename["同名冲突自动让路（gih_*）"]
    Contract["gih.peer.v1 只读协作元数据"]
  end

  Direct --> Gate
  Tools --> Gate
  Gate --> ALS
  Gate --> Signals
  Gate --> Status
  Peers -. "保留对方实现" .-> Rename
  Peers -. "只读声明不越权" .-> Contract
```

哪怕模型从头到尾一次都没有点名调用 GIH，`v3.4` 依然能在 DSH 原生层做好三件事：

1. **精确绑定原生子代理** —— 同描述并发派工、乱序结束、改名工具（如 `delegate_probe`）都能一一对应，绝不串台；无关外部事件只计为 `unknown`，不偷占预留名额。
2. **拦截文件冲突与过期验收** —— 启用 `protect` 后，同时争写同一路径（包括 `src/./a.txt` 和 `apply_patch` 的 `Move to`）会被同步拦在磁盘修改之前；交付物通过校验后若又被改过，验收时会直接标出 `GIH_STALE_ARTIFACT`。
3. **随时看清到底发生了什么** —— 输入 `/gih-status`，直接看本会话的实际状态、覆盖边界、干预记录和未判定项，不让模型靠记忆猜：

```text
GIH-DSH 3.4.0 (host: 0.4.0-rc.2, root: r_71ab851d, epoch: 1)
Mode: guided · balanced | runtimeIntegration: requested=protect effective=protect | memory=off
Coverage: write=operation, edit=operation, apply_patch=operation, subagent=in_process, shell=not_covered, remote=not_covered
What GIH did: orientation.prepared=true, interventions=1, linkedDispatch=2, linkedReservedTask=0, unknownRuns=1
What happened next: gihToolCalls=0, nativeRuns started=2/ended=2/accepted=0
Recent interventions:
  - #1 +12ms admission edit [a01] -> denied (GIH_WRITE_CONFLICT) [guard_denied]
Unknown / cannot determine causality: adapterSaw=unknown, adoption=unknown, billedExtraTokens=unknown, effectOnQuality=unknown
```

---

## 实测对比：骑自行车的鹈鹕

同一个 Windows Desktop **DeepSeek Harness** 环境、同一个模型（`DeepSeek-V4.1-Flash Max` · 标准模式）、同一份单文件 HTML/CSS/SVG 任务，直接看 Edge `1440×1000` 渲染结果：

| 无 GIH 基线版（[`baseline.html`](examples/showcase/pelican-bicycle/baseline.html)） | 使用 GIH 版（[`with-gih.html`](examples/showcase/pelican-bicycle/with-gih.html)） |
| :---: | :---: |
| ![无 GIH 基线版渲染截图](examples/showcase/pelican-bicycle/baseline.png) | ![使用 GIH 版渲染截图](examples/showcase/pelican-bicycle/with-gih.png) |

| 对比维度 | 基线版 | 使用 GIH 版 |
| :--- | :--- | :--- |
| 运动与音频 | CSS 静态腿部 + 海风摆动开关 | **双骨逆运动学（`solveLeg`）+ `rAF` 同步踩踏**、**Web Audio 双响合成车铃** |
| 自检与修复 | 修复开关文字与翅膀接缝 | 发现并修复文案/尾羽重叠及暂停时子动画未同步停止，复测桌面与手机视口 |
| 产物规格 | `45.7 KB` / `1,015` 行 | **`68.1 KB` / `1,670` 行**（零外链、支持 `cqw` 与 `prefers-reduced-motion`） |
| 耗时与成本 | `9m53s` · `37 步` · `¥0.8706` | `17m07s` · `64 步` · `¥1.558` |

> 这组单次对照很好地体现了 GIH 的取舍：多花一些步数，换更扎实的工程实现与自检深度。[查看完整对比与离线 HTML →](examples/showcase/pelican-bicycle/README.md)

---

## 快速安装

支持 **DeepSeek Harness `0.3.0-rc.5`（Cordis `4.2.1`）与 `0.4.0-rc.2`（Cordis `4.3.0`）** 的 Native 工具模式，需要 Node.js `24+` 与 pnpm。

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.4.0
dsh --profile headless --dump-config
```

看到配置里仅出现一次 `- id: gih-dsh`，新开会话即可使用。想先在隔离目录试用，见 [使用指南](docs/USER_GUIDE.md)。

**回退到 `3.3.1`：**

```sh
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add @gih-dsh/bundle@3.3.1
```

---

## 按需调节：工作模式与高级开关

### 三档工作模式 × 五档资源偏好

在 DSH 插件设置卡片里随时切换（当前冻结步骤不受影响，下一步或新会话生效）：

| 工作模式 (`workMode`) | 兼容别名 | 首轮工具数 | 适合怎么用 |
| :--- | :--- | :---: | :--- |
| **`autonomous`（自主）** | `single` | `1` | 只留 `cap_discover`，极低声明开销，需要时自己开工具 |
| **`assisted`（辅助）** | `minimal` | `3` | `cap_discover`、`cap_inspect`、`org_manage`，轻量又顺手 |
| **`guided`（引导 · 默认推荐）** | `full` | `9` | 直接开放预检、知识库、组合工具、上下文与经验读写 |

资源偏好支持五选一：`economy`（节约）/ `balanced`（均衡，默认）/ `time`（时间）/ `quality`（质量）/ `time_quality`（时间＋质量，设置页里任意顺序双选）。默认受管并发上限 `maxManagedConcurrent` 为 `10`（可设 `0–16`）。

### v3.4 高级运行控制

默认采用最稳妥的组合，需要更强保护或跨会话经验时按需开启：

| 设置项 | 可选值 | 默认 | 说明 |
| :--- | :--- | :---: | :--- |
| `runtimeIntegration` | `off` / `observe` / `protect` | `observe` | `observe` 记录观察与覆盖范围；`protect` 开启并发上限、写冲突锁与过期验证拦截 |
| `runtimeHints` | `auto` / `off` | `auto` | 在重复业务失败、已验证产物变更或压缩后恢复约束时注入 `gih:runtime`（≤320B、每任务 ≤2 条） |
| `projectMemory` | `off` / `project` | `off` | 显式开启后仅通过 DSH `storage.domain` 保存脱敏短事实（HMAC 不可逆别名、100 条/30 天） |
| `localTrace` | `off` / `session` | `session` | 内存中保留最多 256 条诊断记录，供 `/gih-status` 随时查看 |
| `toolNaming` | `auto` / `prefixed` | `auto` | 同伴插件先占同名入口时自动退避为 `gih_<name>`；`prefixed` 提前加前缀防反向冲突 |

> 人类命令 `/gih-status` 还支持 `/gih-status json`、`/gih-status memory`、`/gih-status forget-memory <id>` 与 `/gih-status clear-memory`；若命令名已被占用会自动回退为 `/gih-runtime-status`。

<details>
<summary><b>展开 9 个模型工具速查</b></summary>

| 工具 | 作用 | 默认可见档位 |
| :--- | :--- | :--- |
| `cap_discover` | 统一发现入口（`tools` / `opportunities` / `methods` / `external` 四视图，精确 ID 优先，长句自动降权通用文件名） | 自主 / 辅助 / 引导 |
| `cap_inspect` | 查看参数契约、示例、反例、限制与关联经验（`depth: "learning"`） | 辅助 / 引导 |
| `org_manage` | 启停工具、计算图、v2 组织方案、`preview_batch` / `reserve_batch` / `prepare_native_batch` / `release_batch`、独立核验与可选评议、`session_report`、`shed` | 辅助 / 引导 |
| `cap_dry_run` | 只做参数与契约预检，不触发真实计算 | 引导 |
| `cap_create` | 将已启用的本地纯计算工具组合为可复用工具 | 引导 |
| `org_knowledge_query` | 检索组织形态、机制、反模式与 DSH 操作映射（支持 `view: "practice"`） | 引导 |
| `ctx_manage` | 读写作用域工作记忆、分支、冲突记录与上下文压力（支持 `tokenMeter` 与安全 `compact`） | 引导 |
| `exp_query` | 检索历史经验及适用性标记（`stale` / `evidence_missing` / `expired`） | 引导 |
| `exp_record` | 记录假设、质疑（`challenge`）、反驳（`refute`）、修订或彻底遗忘（`forget`） | 引导 |

</details>

---

## 内置资源一览

| `12` | `200` | `12` | `115` | `53` | `40` | `10` |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 纯计算本地工具 | 开放能力参考资料 | 跨领域只读方法卡 | 组织形态 | 可拆用原子机制 | 反模式 | 可选技能（rank `600`） |

所有内置技能通过 DSH `skills.registerProvider` 注册在标准 `BUNDLED_SKILL_RANK = 600`，用户或项目里的同名技能始终优先。

---

## 覆盖边界

把能守住和管不到的地方说清楚，用起来才踏实：

| 通道 | 状态 | 说明 |
| :--- | :---: | :--- |
| `write` / `edit` / `apply_patch`（本地） | **已覆盖** | `protect` 模式下支持操作互斥、多目标全有或全无锁、`reserve_batch` 租约与 TOCTOU 指纹复验 |
| `subagent`（本地进程内） | **已覆盖** | `AsyncLocalStorage` 精确绑定（20 轮交错压测 40/40 零串绑）与 `gih:child-boundary` 边界递交 |
| `shell` / 外部脚本 / 代码生成器 | `not_covered` | 无法在不侵入沙箱的前提下静态判定任意命令写入路径，`/gih-status` 如实标注 |
| `remote` 远程宿主文件 | `not_covered` | `protect` 模式下遇到未知或跨宿主标识直接失败关闭（`GIH_COVERAGE_UNKNOWN`） |

---

## 延伸文档

- [v3.4.0 发布说明](docs/RELEASE-3.4.0.md) · [v3.3.1 发布说明](docs/RELEASE-3.3.1.md) · [完整变更日志](CHANGELOG.md)
- [使用指南](docs/USER_GUIDE.md) · [v3.2 迁移与示例](docs/V3.2_MIGRATION_GUIDE.md) · [架构说明](docs/ARCHITECTURE.md) · [执行边界](docs/SECURITY.md)

<details>
<summary><b>从源码运行验证</b></summary>

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build:client
npm run verify
npm run bench
npm run test:headless -- ../dsh-hosts/cli-0.3.0-rc.5/node_modules/@deepseek-ai/dsh/lib/bin.js
node scripts/check-market.mjs ../dsh-hosts/cli-0.3.0-rc.5 --require-commit-verify
npm run test:headless -- ../dsh-hosts/cli-0.4.0-rc.2/node_modules/@deepseek-ai/dsh/lib/bin.js
node scripts/check-market.mjs ../dsh-hosts/cli-0.4.0-rc.2 --require-commit-verify
```

`src/client.js` 保持可读 ESM 供 Node 测试导入；DSH 浏览器端加载构建产物 `lib/client.js`（由 `npm run build:client` 及 `prepack` 自动生成）。

</details>

## 插件市场收录授权

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information on the site.

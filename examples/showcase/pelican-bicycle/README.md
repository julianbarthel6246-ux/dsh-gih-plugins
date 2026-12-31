# 实测对比案例：鹈鹕骑自行车单文件网页

这是一个来自真实 Windows 桌面端 **DeepSeek Harness** 会话的 A/B 对比案例：使用同一模型（`DeepSeek-V4.1-Flash Max` · 标准模式）和相同的核心任务描述，对比**未启用 GIH** 与**启用 GIH-DSH** 生成的单文件 `index.html`。

## 提示词与实验条件

- **基线版（`baseline.html`）**：
  > `在当前目录用 HTML/CSS/SVG 写一个单文件 index.html，画一只鹈鹕骑自行车。`
- **GIH 版（`with-gih.html`）**：
  > `使用GIH插件，在当前目录用 HTML/CSS/SVG 写一个单文件 index.html，画一只鹈鹕骑自行车。`
- **运行环境**：Windows Desktop DeepSeek Harness、`DeepSeek-V4.1-Flash Max` · 标准模式、无外链单文件。

## 渲染效果对比

以下为同一 `1440×1000` 视口下用 Edge 实际渲染的截图：

| 无 GIH 基线版（`baseline.html`） | 使用 GIH 版（`with-gih.html`） |
|---|---|
| ![无 GIH 基线版渲染截图：复古海岸骑行海报](./baseline.png) | ![使用 GIH 版渲染截图：杂志封面式骑行海报](./with-gih.png) |

## 结果对比

| 维度 | 无 GIH 基线版（[`baseline.html`](./baseline.html)） | 使用 GIH 版（[`with-gih.html`](./with-gih.html)） |
|---|---|---|
| 文件体积 / 行数 | `45.7 KB` / `1,015` 行 | **`68.1 KB` / `1,670` 行** |
| 骑行运动与力学 | CSS 静态腿部 + 海风摆动 | **双骨逆运动学（`solveLeg`）+ `requestAnimationFrame`** 同步驱动曲柄、牙盘、双腿与脚掌踩踏 |
| 音频与交互 | 1 个 CSS 海风开关（ON/OFF），无音效 | **Web Audio API 合成双响车铃**（1760 / 2637 / 3520 Hz 泛音 + 指数包络）、摇铃/水波视觉反馈、完整暂停/继续（覆盖微光与水尘子动画） |
| 响应式与无障碍 | 基础媒体查询 | **CSS Container Queries（`cqw`）+ `prefers-reduced-motion`**，桌面端与 `390×844` 手机视口零横向溢出、零外链、零控制台报错 |
| 自检与修复深度 | 修复了开关文字与翅膀接缝 | 主动发现并修复了左侧文案与尾羽重叠、暂停时微光与水尘子动画未停住的问题，并复测桌面与移动端视口 |
| 耗时 / 步数 / 费用 | `9 分 53 秒` · `2 轮 37 步` · `2.1M tok` · `¥0.8706` | `17 分 7 秒` · `2 轮 64 步` · `4.4M tok` · `¥1.558` |

## 诚实说明与本次观察

- **单次实测观察**：这是一次真实桌面端 A/B 对比记录，**不是统计意义上的基准评测**。
- **成本与质量权衡**：GIH 版本消耗了更多步数、token 与时间，换取了更深的自检修复和更高的交互/运动工程完整度（逆运动学踩踏、Web Audio 合成音效、子动画暂停一致性）。
- **直接促使 v3.0.3 改进**：在实测中，用户需要在提示词里显式加上「使用GIH插件，」模型才会更积极地动用 GIH。**`v3.0.3`** 据此强化了默认 `L0_ENVIRONMENT_OVERVIEW`、开启了默认 `cordis.patch.yml` 中的 `enableProactiveHints: true`（按每轮用户消息变化去重注入，不刷屏），并补充了复杂任务的默认 GIH 工作流提示。

## 直接打开对比

下载本目录的两个文件，用浏览器直接打开即可离线对比（零外链依赖）：

- [`baseline.html`](./baseline.html)（无 GIH 基线版）
- [`with-gih.html`](./with-gih.html)（使用 GIH 版）

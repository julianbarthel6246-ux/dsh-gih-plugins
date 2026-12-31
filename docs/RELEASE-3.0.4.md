# GIH-DSH v3.0.4

**兼容宿主**：DeepSeek Harness `0.3.0-rc.5` || `0.4.0-rc.2`（Native 模式）

本版本重点解决「实际对话中模型仍不够积极调用 GIH」的问题，在保持 `enableProactiveHints` 仅在默认配置（`cordis.patch.yml`）开启、纯寒暄与简单问答静默直接作答、所有工具参数契约不变的前提下，做了 5 项高杠杆改进：

## 主要更新

1. **尾置高权重提示（`src/dsh-plugin.js`）**：
   - 将 `gih-dsh` 指导消息从 `decision.messages` 开头改为追加在末尾（紧邻最新用户消息），显著提升模型在首轮及多轮对话中的注意力权重，且对第 2 步工具循环不重复注入、更利于 KV-cache 复用。
2. **清除不可调用的 `reference` 噪声（`src/capability-awareness.js`）**：
   - 当运行时已绑定真实工具时，不再用未安装的 `reference` 目录条目（如 `web.browser.playwright`、`data.sql.duckdb`）稀释主动提示。
3. **按任务域生成可直接执行的 JSON 起步调用**：
   - 针对视觉/HTML/CSS/SVG、数据/CSV/JSON、代码/排错/重构、评审/规划及通用实质性任务，生成对应的 `cap_discover`、`org_knowledge_query`、`ctx_manage` JSON 参数示例；纯寒暄与单行四则运算（如 `hi`、`你好`、`谢谢`、`1+1`、`ok`）保持静默。
4. **严格适配启动模式（`bootstrapMode`）**：
   - `single` 模式第一步明确提示 `openManager: true` 解锁 `org_manage`；`dual` / `minimal` 模式引导按需 `activate_tools`；`full` 模式引导并行调用 `cap_discover` + `org_knowledge_query` + `ctx_manage`。
5. **强化元工具描述与 `gih-direct-solving-first` 技能**：
   - 为 `cap_discover`、`org_knowledge_query`、`ctx_manage`、`org_manage`、`exp_query`、`exp_record` 补充明确的起步与自检行动前缀，保持所有 schema/契约完全兼容。

## 安装与升级

```bash
# 通过 Git 标签安装
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.4"
```

或在 DSH 桌面端插件管理器中更新至 `3.0.4`（也可下载下方 `gih-dsh-bundle-3.0.4.tgz` 并核对 `SHA256SUMS`）。

## 验证说明

- GitHub Actions CI 在 **DSH `0.4.0-rc.2`** 与 **DSH `0.3.0-rc.5`** 双版本上完整通过单元测试、集成/安全/E2E、35 项 DSH 宿主测试、24/24 eval、5 模式 `test:headless`、`check:market` 与安装包安装/卸载回归。
- 注意：CI 使用确定性离线脚本 provider 验证尾置注入、去重与多轮重触发；真实 LLM 的实际调用频率仍建议在桌面端会话中结合自身模型验证。

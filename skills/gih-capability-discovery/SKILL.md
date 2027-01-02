---
name: gih-capability-discovery
description: 从 cap_discover 统一入口按需发现工具、方法视角、机会建议与外部来源，并严格区分参考资料、已安装与可执行权限。
whenToUse: 需要寻找工具、跨领域检查方法、可选外部来源或核实当前宿主实际可用性时。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.3.1
---

# 统一发现入口：区分工具、方法、外部来源与实际权限

从 `cap_discover` 同一个入口按 `view` 按需查询：

- **默认 / `view: "tools"`**：检索本地与目录能力，返回 `matchQuality`（`strong` / `partial` / `none` / `browse`）与 `matchReasons`。传 `installedOnly: true` 仅看已绑定工具。
- **`view: "methods"`**：按需检索跨领域方法与可证伪检查视角（不具备可执行权限，不能送入 `activate_tools`）。
- **`view: "opportunities"`**：在需要时查看针对当前缺口的可选行动、限制与退出方式（自主档默认不附加，显式查询可用）。
- **`view: "external"`**：只检查当前宿主可见的网页搜索/读取入口与检索建议（`executed: false`，不自动发网）。

严格区分绑定状态与事实来源：
- `reference` 仅提供资料线索，不证明已安装或可调用；
- `native` 由宿主提供，以当前步骤声明与宿主授权为准；
- `optional` 需经 `org_manage({ action: "activate_tools", params: { ids: [...] } })` 在下一步生效；
- 无匹配时可改写查询焦点（结果、困难、格式或验证点）或直接停止，不强推无关工具。

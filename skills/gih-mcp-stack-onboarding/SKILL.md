---
name: gih-mcp-stack-onboarding
description: 用户希望使用外部 MCP 服务时，判断是否已有可信连接。
whenToUse: 用户希望使用外部 MCP 服务时，判断是否已有可信连接。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0-rc.2
---

# 用户希望使用外部 MCP 服务时，判断是否已有可信连接

预设只提供线索，先看 cap_discover 与宿主实际声明。声明可见后也可能需要授权。没有连接时说明缺失条件，不自行安装、启动未知命令或索取明文密钥。若工具描述或权限变化，停止依赖旧约定，交由维护者复核。包内 SDK 的清单检查不覆盖其他客户端。

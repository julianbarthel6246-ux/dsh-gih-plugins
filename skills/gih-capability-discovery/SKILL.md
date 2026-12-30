---
name: gih-capability-discovery
description: 需要寻找工具或核实可用性时，区分资料和实际接口。
whenToUse: 需要寻找工具或核实可用性时，区分资料和实际接口。
disable-model-invocation: false
user-invocable: true
metadata:
  owner: gih-dsh
  version: 3.0.0-rc.2
---

# 需要寻找工具或核实可用性时，区分资料和实际接口

可用 `cap_discover({"query":"分词","installedOnly":true})` 寻找已绑定工具，或不带过滤器查资料。用 `cap_inspect({"id":"gih_tokenize","depth":"learning"})` 读参数、限制、示例和近期记录。

- reference 只能提供线索。目录里的安装提示和示例不证明工具已存在。
- native 由宿主提供。沿实际名称直接调用，授权由宿主裁定。
- optional 在需要时用 `org_manage({"action":"activate_tools","params":{"ids":["gih_tokenize"]}})`。查看 activated 与 skipped，等待下一步的工具声明。
- deferred 是尚可按需启用的管理接口。按 next 提示使用 org_manage，下一步再看声明。
- meta 为常驻 GIH 接口。在调用返回前都不要声称已成功。

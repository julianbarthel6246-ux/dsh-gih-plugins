# 在独立 DSH 配置下试用 3.0.2

从仓库根目录开始。下方手动接入示例需要先运行 `npm pack --ignore-scripts --pack-destination ..`，生成安装包。使用 GitHub 安装可直接参阅 [首页](../README.md)。仅做自动验证可直接执行 README 的命令。这里给出手动接入打包文件的步骤，使用独立 profile，避免影响日常会话。Windows 指令供参考，本轮只在 Linux 执行。

## 准备 CLI 和测试目录

```sh
# 也可替换为 @deepseek-ai/dsh@0.3.0-rc.5（双版本均支持）
npm install --prefix ../gih-test-cli --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.4.0-rc.2
export DSH_HOME="$(mktemp -d)"
cli=../gih-test-cli/node_modules/@deepseek-ai/dsh/lib/bin.js
node "$cli" --profile headless --dump-config
npm install --prefix "$DSH_HOME/profiles/headless" --ignore-scripts --no-audit --no-fund ../gih-dsh-bundle-3.0.2.tgz
```

也可以用 PowerShell 完成同一准备工作。

```powershell
# 也可替换为 @deepseek-ai/dsh@0.3.0-rc.5（双版本均支持）
npm install --prefix ../gih-test-cli --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.4.0-rc.2
$env:DSH_HOME = Join-Path $env:TEMP ("gih-trial-" + [guid]::NewGuid().ToString("N"))
$cli = (Resolve-Path ../gih-test-cli/node_modules/@deepseek-ai/dsh/lib/bin.js).Path
node $cli --profile headless --dump-config
$profileDir = Join-Path $env:DSH_HOME "profiles/headless"
$bundle = (Resolve-Path ../gih-dsh-bundle-3.0.2.tgz).Path
npm install --prefix $profileDir --ignore-scripts --no-audit --no-fund $bundle
```

在新目录的 profiles/headless/package.json 中，将 `"@gih-dsh/bundle"` 加入 `dsh.profile.bundles` 数组一次。将 profiles/gih-single.patch.yml 的设置合并到新目录的 profiles/headless/cordis.patch.yml。重复运行 dump-config，确认只有一个 gih-dsh 节点。使用真实模型需在试用 profile 配置相应提供方，可能产生费用。关闭本次终端会话即可结束临时环境变量的作用。

## 模型能学到什么

以下各段相互独立，模型可以选用任何一项，也可以不用工具。每次启用之后等待下一步声明。受限工具能否实际调用以本步宿主裁定为准。

1. 单入口可用 `cap_discover({"query":"cap_inspect","installedOnly":true,"openManager":true})`。只查询时省略 openManager。待出现 org_manage，调用 `{"action":"activate_tools","params":{"ids":["cap_inspect","org_knowledge_query","gih_csv_parse"]}}`。
2. 向 cap_inspect 传 `{"id":"org_manage","depth":"learning"}` 获取接口、例子和经验。关注 stale 标记、历史失败以及当前契约。历史经验只提供线索。
3. 向 org_knowledge_query 传 `{"layer":"form","query":"同行评审","limit":1}`，再按返回的 id 查详情。layer 可为 form、mechanism、dsh_operation、antipattern 或 all，all 覆盖四类结构化条目。省略 layer 可搜旧文章并获得少量跨层提示。用 offset 与 limit 翻页。通过 org_manage 的 trace_form 和 trace_dsh_op 可前后追踪映射。检查 binding，host_unverified 与 sdk_only 不提供原生调用承诺。

## 查看并执行一张计算图

把以下对象传给 org_manage。check_graph 只做预检。将 action 改成 run_graph 后实际执行同一组 params。分数 95 和 88 合计 183，有一人达到 90 分。把断言改成 184 会返回 VERIFICATION_FAILED。把 90 改成 96 会让 high 变成 0，合计断言仍能通过。想核对多个结论时需要分别检查。

```json
{
  "action":"check_graph",
  "params":{
    "input":{"text":"code,note,score\n001,\"a\nb\",95\n002,b,88"},
    "graph":{"op":"serial","steps":[
      {"op":"call","capability":"gih_csv_parse"},
      {"op":"verify","assert":{"path":"sum","op":"eq","value":183},
       "step":{"op":"parallel","branches":[
         {"id":"sum","step":{"op":"aggregate","source":"$prev.rows","reducer":"sum","field":"score"}},
         {"id":"high","step":{"op":"serial","steps":[
           {"op":"filter","source":"$prev.rows","when":{"path":"score","op":"gte","value":90}},
           {"op":"aggregate","reducer":"count"}
         ]}}
       ]}}
    ]}
  }
}
```

运行结果读取 value.value.sum 与 value.value.high。CSV 默认转换普通十进制数，保留前导零字符和超出安全整数范围的整数。输入加 `"inferNumbers":false` 可完全保留文本，数值归约会拒绝文本。重复表头、错误列宽、未闭合引号会报错。

## 收回工具

org_manage 的 status 查看可选工具和组织图。deactivate_tools 撤回指定工具。downscale_budget 只能下调限额。shed 清除当前可选工具和组织草图，single 也会收回管理入口。历史、记忆和快照保留。彻底停用请在 profile 改为 `bootstrapMode: "off"` 后重新加载。

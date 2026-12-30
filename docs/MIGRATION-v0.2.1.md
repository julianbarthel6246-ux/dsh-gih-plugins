# 从四个独立插件迁移到 GIH-DSH

旧索引与新版共用 URL。刷新索引只改变可发现的安装项，原有 profile 中的包仍会保留。新版适配 DSH 0.3.0-rc.5 与 0.4.0-rc.2（Native 模式），建议先使用新的测试 profile。旧版的运行历史、配置文件和补丁不会自动转换。

| 旧包 | 升级时检查 |
|---|---|
| dsh-plugin-gih-side-effect-guard | 新版计算图不提供原来的副作用重试防护 |
| dsh-plugin-gih-compute-brake | 激活工具上限不能代替全局费用或调用预算 |
| dsh-plugin-gih-perception | 新版不接管旧文件监视 |
| dsh-plugin-gih-telemetry | 新版经验轨迹不替代旧 A/B 遥测 |

先备份原配置并记录插件列表。移除旧包时仅对确认不再需要的包运行 `dsh plugin --profile headless remove <旧包名>`，同步清理该包对应的本地补丁引用。按 [安装步骤](../README.md) 加入新包。出现兼容问题时可切回原 profile，旧版的固定安装说明仍可在 [v0.2.1](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/tree/v0.2.1) 查阅。

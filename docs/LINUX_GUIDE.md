> 以下为 rc.1 历史资料。当前统计、接入方式和能力边界见 [README](../README.md) 和 [使用指南](USER_GUIDE.md)。

# Linux 使用与运行指南

## 适用环境（已实测基线）
- **操作系统**：Linux x64（Ubuntu / Debian 等主流发行版）
- **Node.js**：Node.js v24.24.0（推荐 22+ / 24 LTS）
- **宿主版本**：`@deepseek-ai/dsh@0.4.0-rc.2`
- **可选依赖**：Python 3（用于 `scripts/export-knowledge.mjs` 生成 `knowledge.sqlite`）

## 快速启动与验证
```bash
npm install
npm run validate       # 9 项静态资产、契约与三层引用完整性校验
npm test               # 单元 / 集成 / 安全 / 端到端与十大挑战测试
npm run demo           # 运行 4 个可独立执行示例
npm run eval           # 24 个行为观测场景评估
npm run test:dsh       # 官方 @deepseek-ai/dsh@0.4.0-rc.2 组件测试
npm run check:types    # tsc --noEmit --strict 类型检查
npm run test:headless  # full / minimal / dual 三模式无头验证（离线 provider）
npm run export         # 导出 JSONL / CSV / GraphML / SQLite 多格式知识库
node bin/gih-dsh.mjs doctor
```

## 启动核心模式配置
可通过 `profiles/` 或 `cordis.patch.yml` 切换 `bootstrapMode`：
- `off`：0 个常驻工具（完全回退 DSH 原生）
- `single`：1 个入口（`cap_discover`）
- `dual`：2 个入口
- `minimal`：3 个入口（`cap_discover`、`cap_inspect`、`org_manage`）
- `full`：9 个入口

启用 `lazyBootstrap: true` 时，冷启动不预读静态目录和知识库文件，实测冷启动耗时从 `63.86ms` 降至 `1.51ms`。

## 安全与隔离建议
- DSH 自身目前无插件级能力沙箱；生产部署运行不可信工具或外部脚本时，建议依赖操作系统的 `bubblewrap` + Landlock 或容器隔离。
- GIH-DSH 默认禁用执行模型生成的任意 JS/Python，并通过权限交集（`permission intersection`）确保组合能力不会扩大宿主授权范围。
- 若多个工作区共享同一个 DSH Host profile，请留意有状态 MCP 服务器的跨工作区隔离风险（参考 [deepseek-harness#17005](https://github.com/deepseek-ai/deepseek-harness/discussions/17005)）。

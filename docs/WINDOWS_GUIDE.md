> 以下为 rc.1 历史资料。当前统计、接入方式和能力边界见 [README](../README.md) 和 [使用指南](USER_GUIDE.md)。

# Windows 使用与故障排查指南

## 适用环境
- **操作系统**：Windows 10/11（x64 / ARM64）
- **Node.js**：推荐 Node.js 22+ 或 24 LTS（已验证版本基线为 Node 24）
- **宿主版本**：`@deepseek-ai/dsh@0.3.0-rc.5` / `@deepseek-ai/dsh@0.4.0-rc.2`

## 安装与基础验证
```powershell
npm install
npm run validate
npm test
node bin/gih-dsh.mjs doctor
```

## Windows 已知风险与防护建议（基于 DSH 社区讨论）
1. **避免在 DSH 安装目录内创建 NTFS Junction**（参考 [deepseek-harness#16985](https://github.com/deepseek-ai/deepseek-harness/discussions/16985)）
   - Windows Desktop 从 `0.4.0-rc.1` 升级到 `0.4.0-rc.2` 时，安装器递归清理旧目录可能穿透 NTFS junction 并误删关联目录。
   - 建议将插件与自定义数据放在独立目录，升级前检查并移除 `resources\app\runtime` 下的任何 junction。
2. **控制长会话中的内联 Base64 图片载荷**（参考 [deepseek-harness#17004](https://github.com/deepseek-ai/deepseek-harness/discussions/17004)）
   - 长期运行的 Windows Desktop 会话若包含大量内联 `data:image/png;base64` 事件，可能导致内存持续攀升与 pagefile 压力增大。
   - 建议将大体积媒体保存在外部路径，会话仅保留引用。
3. **排查系统级原生崩溃代码 `0xC0000005`**（参考 [deepseek-harness#16852](https://github.com/deepseek-ai/deepseek-harness/discussions/16852)）
   - 若多个子进程（`powershell.exe`、`cmd.exe`、`python.exe`）连续出现 `3221225477`（`0xC0000005`），先排查 Windows 事件日志（Event ID 1000）、驱动或杀毒软件，而不是让智能体反复重试工具调用。
4. **PowerShell 路径与编码**
   - JSON/YAML 文件统一使用 UTF-8（无 BOM）。
   - 执行导出脚本 `node scripts/export-knowledge.mjs` 时如未安装 Python 3，脚本会跳过 SQLite 文件生成并继续输出 JSONL / CSV / GraphML。

## 当前验证状态说明
- 本仓库的自动化测试与 Headless 验证目前在 **Linux + Node v24.24.0** 环境执行。
- **尚未在真实 Windows 物理机完成端到端自动化回归**；Windows 兼容性主要通过跨平台 `node:path` / `node:fs` 约定与上游社区问题调研保障。

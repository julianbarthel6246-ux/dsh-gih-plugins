# GIH-DSH v3.0.5

**兼容宿主**：DeepSeek Harness `0.3.0-rc.5` || `0.4.0-rc.2`（Native 模式）

本版本修复插件在中文界面的标题和简介仍显示英文的问题，不改变任何工具、技能或运行逻辑。

## 修复内容

1. **`locale/zh-cn.json` → `locale/zh.json`**：DSH 的内置语言 id 是 `zh` 和 `en`，包元数据读取器直接以 `locale/` 下的文件名作为语言键。旧文件名生成的是 `zh-cn` 键，界面按 `zh` 查找不到，因而回退英文。
2. **`market/index.json` 中文键改名**：插件标题、简介、分类标题与栏目名统一使用 `zh`，与市场发现页的 `resolveText` 查找一致。
3. **防回归校验**：资产校验、`gih-dsh doctor`、市场校验与单元测试都会检查 `en` / `zh` 语言键，拒绝旧 `zh-cn` 文件或键名。

## 安装与升级

```sh
dsh plugin --profile <配置名> add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#v3.0.5"
```

已安装旧版的桌面用户可在插件管理器中更新到 `3.0.5`，或替换为上述 Git 标签后重启 DSH。仅更新文件而不重启时，元数据缓存可能仍显示旧文案。

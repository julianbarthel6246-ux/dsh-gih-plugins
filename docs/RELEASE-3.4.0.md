# GIH-DSH v3.4.0 · 原生执行控制、多智能体真实绑定、插件共存与运行时可观测性

v3.4.0 将 GIH-DSH 从「首轮说明 + 主动调用工具」推进到 **DSH 原生执行层**：即使模型全程未主动点名调用 GIH，系统仍可在有证据的节点完成原生子代理精确关联、并发与文件冲突保护（显式开启 `protect` 时）、有界任务中提醒、以及诚实的 `/gih-status` 运行时成效摘要，同时保持模型自主判断权与对第三方插件的零侵入共存。

## 主要变更

1. **原生执行控制（默认 `observe`，可选 `protect` / `off`）**：
   - 接入 DSH 四阶段管线：`tools/pre-execute` → `ctx.tools.guard`（审批后同步原子判定）→ `tools/execute`（`C16` TOCTOU 指纹复验）→ `tools/result`（`C04` 单次释放）。
   - `protect` 模式保护 `write`、`edit`、`apply_patch`（含 `Move to` 全有或全无锁）与 `reserve_batch` 写集合租约，并在验证通过后若再次修改目标则触发 `GIH_STALE_ARTIFACT`（`C10`）。
   - 绝不覆写用户或同伴插件的 `deny`/`ask` 决策（`C14`）；明确标注未覆盖通道：`shell=not_covered`、`remote=not_covered`。
2. **多智能体真实绑定（Path A + Path B）与边界隔离**：
   - 移除 `candidates[0]`、`activeAgents.size === 1` 等猜绑兜底（修复 `B1`、`C17`）。
   - Path A 通过 `AsyncLocalStorage` 一次性票据关联零 GIH 提及原生子代理（含改名 `delegate_probe` 20 轮交错压测零串绑），无关外部事件记为 `unknown` 且占用 0 个预留任务（`C01`）。
   - Path B 新增 `org_manage.prepare_native_batch` 生成 DSH 合规短名，严格只读不可用时 fail-closed（`GIH_ISOLATION_UNAVAILABLE`），经 `gih:child-boundary` 仅递交当前子任务边界。
3. **冲突安全共存与三层插件协作**：
   - 修复 `P1`：同作用域同伴插件已先注册 `cap_discover` 等入口时，保留对方工具并将 GIH 入口自动退避为 `gih_cap_discover`（`toolNaming: "auto" | "prefixed"`），仅改写 GIH 自身引导模板。
   - 新增 `gih.peer.v1` 只读元数据校验与可选适配器接口（`grantsPermissions` 强制 `false`）。
4. **任务中动态信号、检索优化与默认关闭的跨会话经验**：
   - `gih:runtime` 有界提示（≤320 UTF-8 字节、每任务 ≤2 条、同类冷却 ≥6 步）：3× 同类业务失败（排除拒绝与取消，成功后重置）、已验证交付物被修改、压缩提交后恢复活跃约束、以及可选项目记忆召回。
   - 长句检索自动降权通用文件名（如 `index.html`），避免误召回索引类工具。
   - 新增 `projectMemory`（默认 `off`，显式 `project` 走 DSH `storage.domain`、不可逆 HMAC 别名、100 条/30 天、并发升代防竞态 `MEMORY_EPOCH_STALE`）。
5. **运行时可观测性（`/gih-status`）与 W0 缺陷修复**：
   - 新增人工斜杠命令 `/gih-status`（支持 `json` / `memory` / `forget-memory <id>` / `clear-memory`，非第 10 个模型工具），明确列出已覆盖/未覆盖通道与未知因果项（`adapterSaw` / `adoption` / `billedExtraTokens` / `effectOnQuality`）。
   - Inspector 第 5 标签（Guard & Budget Audit）内集成 Runtime Effectiveness 面板（保持既有 5 标签契约）。
   - 修复 `R1` / `R2`（视图去重计数与 `suggestion` 记录）、`R3×2` / `R4`（`preview_batch` 与 `reserve_batch` 共享资格校验）、`R5×2`（传递前置闭包拓扑 DP 截止时间检查）。

## 安装、升级与回退

适用 DeepSeek Harness `0.3.0-rc.5`（Cordis `4.2.1`）与 `0.4.0-rc.2`（Cordis `4.3.0`）的 Native 工具模式（以 `headless` 配置为例）：

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.4.0
dsh --profile headless --dump-config
```

- **默认安全姿态**：新安装与升级默认 `runtimeIntegration: "observe"`（只观察不拦截）、`runtimeHints: "auto"`、`projectMemory: "off"`、`localTrace: "session"`、`toolNaming: "auto"`；原有 `workMode: "guided"`、`resourcePreference: "balanced"`、`orientation: "on"`、`maxManagedConcurrent: 10` 保持不变。
- **免重装降级**：在设置页高级区或配置中可将 `runtimeIntegration` 调为 `observe` → `off`，将 `projectMemory` 调为 `off` 并执行 `/gih-status clear-memory`。
- **回退至 `3.3.1`**：

```sh
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add @gih-dsh/bundle@3.3.1
```

## 验证范围与未验证项

- 双宿主（DSH `0.3.0-rc.5` / Cordis `4.2.1` 与 DSH `0.4.0-rc.2` / Cordis `4.3.0`）：全量 `npm run verify` / `test:dsh`（含 `C01–C18` 真实挂载插件向量、20 轮交错压测、`05` 共存矩阵、G4 真实 `dsh-storage-domain` + `dsh-storage-json`、`eval` 24/24、`tsc`）、独立 `check.py` 43/43、`discovery.mjs --candidate` 60/60、`overlap.mjs --require-parallel`、`qualified.mjs`、`test:headless`、`check:market --require-commit-verify` 及 16 矩阵 CLI 安装/卸载/回滚实测。
- Microsoft Edge 无头浏览器验证 `client/inspector.html`（`1280px` 与 Windows 最小窗口 `504px` 均 `overflow: false, tabs: 5, errors: 0`）。
- **明确未覆盖 / 未运行**：`shell` 与 `remote` 通道标 `not_covered`；付费在线 LLM 大规模 A/B 测评与 Windows Desktop 个人配置目录实机点按未运行（不宣称速度、准确率或费用改善）。

[v3.3.1 版本说明](RELEASE-3.3.1.md) · [使用指南](USER_GUIDE.md) · [问题反馈](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/issues)

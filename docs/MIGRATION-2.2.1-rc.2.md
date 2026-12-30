# 迁移说明：2.2.1-rc.1 -> 2.2.1-rc.2

## 1. 组合工具默认输出收窄（Breaking / 行为变更）
- **旧行为（rc.1）**：`composite_tool` 执行后在 `outputs` 中返回完整 `state`，包含原始 `input` 与全部中间步骤输出。
- **新行为（rc.2）**：默认仅在 `outputs` 中返回**最后一步**的 `outputKey`（不回显 `input`，中间态在最后一次引用后立即释放）。
- **显式选择与兼容开关**：
  - 如需返回特定步骤输出，请在 `cap_create` 中传入 `returnKeys: ["tok", "counts"]`（校验键存在）。
  - 如需保留 rc.1 含 `input` 与所有中间态的旧格式，请在 `cap_create` 中显式传入 `legacyFullState: true`。
- **UTF-8 字节上限**：渲染前按 UTF-8 字节校验输出大小（默认 64 KiB，可通过 `maxOutputBytes` 收紧）。超限时返回结构化对象 `{ ok: false, code: "OUTPUT_TOO_LARGE", truncated: true, actualBytes, maxBytes, retrieval: { available: false, ... } }`，不会截断 JSON 字符串或生成虚构取回引用。

## 2. 注册前端口兼容性检查与 `cap_dry_run` 预检
- `cap_create` 在注册 `composite_tool` 前执行无副作用的端口兼容性检查（`compatible` / `incompatible` / `unknown` 三态）。
- 确定不兼容时拒绝注册且不残留工具、不占用活跃名额，并返回机器可读字段：`stage: "compose"`、`code: "INCOMPATIBLE_PORT"`、`stepIndex`（0 起算）、`from`、`to`、`missing`、`unexpected`、`executed: false`。
- 组合注册成功后对外声明其**真实外部输入契约**（从实际读取外部 `input` 的步骤推导并合并），`cap_dry_run` 将按该外部契约校验参数。
- 可直接调用 `cap_dry_run({ id: "cap_create", args: <composite_spec> })` 在注册前预检组合连线，无需新增常驻工具。

## 3. 结构化失败轨迹与执行/业务结果分离
- Layer-1 事实轨迹新增白名单诊断字段：`delivered`、`execution_ok`、`business_ok`、`executed`、`stage`、`code`、`stepIndex`、`fieldPath`、`expectedType`、`actualType`、`retryable`、`proposalHash`、`parent_trace_id`、`contract_hash`。不保存原始用户正文或原始错误字符串。
- 原生宿主工具（`binding === "native"`）正常返回 `{ found: false }` 时不再被全局误判为执行失败（`execution_ok: true`, `business_ok: "unknown"`）。
- 注册前失败归属到 `cap_create`，可通过 `cap_inspect({ id: "cap_create", depth: "learning" })` 复查。
- `cap_inspect(..., depth: "learning")` 对旧版本经验自动标记 `stale: true`。
- 组合创建时固定成员 `contract_hash`；成员被撤回或契约变更后，旧组合在调用该成员前即明确中止（`MEMBER_UNAVAILABLE` / `MEMBER_CONTRACT_CHANGED`）。

## 4. `cap_discover` 准确计数、游标分页与生命周期
- `cap_discover` 先计算当前代理可见范围与过滤条件的全部候选，再切片分页；`totalMatched` 不再随 `limit` 变化，并新增 `returned`、`hasMore`、`nextCursor`、`catalogRevision`。
- 目录发生变化（宿主新增/撤回工具、注册/注销能力）后，旧游标自动失效并返回 `code: "STALE_CURSOR"`。
- 返回条目新增 `lifecycle`（`bound`、`activation_requested`、`declared_in_current_step`、`authorization`）；本步刚激活但尚未进入下一步声明的工具显示 `next: "pending_next_step"`。

## 5. 维护者受控本地纯计算提供方接口
- 新增导出 `registerLocalProvider(ctx, toolDef)`，供宿主维护者在运行时注册/撤回本地纯计算工具（模型无权自行调用）。
- 默认仍然禁止直接运行模型生成的 JS/Python，也不开放任意宿主工具的间接调用。

# `dsh-plugin-gih-side-effect-guard`

Independent runtime plugin for **DeepSeek Harness (`dsh >=0.3.0-rc.4 <0.5.0`)** that prevents blind duplicate side effects after ambiguous timeouts or post-dispatch aborts — with **0 token overhead on healthy calls**.

## Behavior

- **Healthy tool calls**: strictly **0 injected tokens** and **0 prompt edits**.
- **Tri-state tracking** per agent (`CONFIRMED_APPLIED`, `CONFIRMED_NOT_APPLIED`, `UNKNOWN_OR_PARTIAL`):
  - Clean success → `CONFIRMED_APPLIED`.
  - Pre-dispatch denial/abort or ordinary application/test failure → `CONFIRMED_NOT_APPLIED` (no lock).
  - `TOOL_TIMEOUT`, post-dispatch `ABORTED`, `TOOL_OUTCOME_UNKNOWN`, or transport ambiguity (`ECONNRESET`, `ETIMEDOUT`, `socket hang up`, etc.) → `UNKNOWN_OR_PARTIAL` + one terse factual notice.
- **Monotonic fail-closed guard (`ctx.tools.guard()`)**: runs *after* `tools/pre-execute` and host approval (never weakens host `ctx.approval` or sandbox). Blocks immediate blind duplicate retries (`SIDE_EFFECT_RETRY_BLOCKED`) while returning actionable recovery guidance naming reconciliation tools (`read`, `glob`, `grep`, `web_fetch`, `job_list`, `job_output`) or a fresh `idempotency_key` if supported by the tool.
- **Causal reconciliation**: only a successful read/status check dispatched *after* an `UNKNOWN_OR_PARTIAL` lock was recorded clears that lock (a parallel `read` from the same batch cannot wipe it prematurely).
- **Uninstall-safe persistence**: writes `plugin:gih-guard/state` via `appendPluginRecord` (`ignorable: true`), keeping historical sessions 100% replayable after uninstall.

## Configuration

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Master toggle for clean A/B ablation |
| `guardedTools` | `string[]` | `['bash', 'pwsh', 'write', 'edit', 'str_replace_editor', 'apply_patch', 'delete*', 'create*', 'update*', 'post*', 'put*', 'send*', 'submit*', 'deploy*', 'mcp_*']` | Tool names or `*`-wildcards tracked for side effects |
| `readonlyTools` | `string[]` | `['read', 'glob', 'grep', 'list_dir', 'web_search', 'web_fetch', 'skill', 'job_list', 'job_output', 'cordis_inspect', 'gih_watch', 'gih_unwatch']` | Read-only tools explicitly exempt from locking |
| `reconcileTools` | `string[]` | `['read', 'glob', 'grep', 'list_dir', 'web_fetch', 'job_list', 'job_output']` | Successful inspection tools that clear `UNKNOWN_OR_PARTIAL` locks |
| `blockAppliedDuplicates` | `boolean` | `false` | When `true`, also blocks exact repeats of already `CONFIRMED_APPLIED` calls |
| `lockTtlMs` | `number` | `300000` | Lock expiration window in milliseconds (`0` disables TTL eviction) |
| `treatUnknownErrorsAsAmbiguous` | `boolean` | `false` | Treat unclassified errors on guarded tools as `UNKNOWN_OR_PARTIAL` |
| `persistPluginRecords` | `boolean` | `true` | Record `plugin:gih-guard/state` events in the session log |

## Install & Uninstall

```bash
# Install standalone from local path or pinned Git target
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-side-effect-guard

# Uninstall cleanly (session replay remains intact)
dsh plugin --profile headless remove dsh-plugin-gih-side-effect-guard
```

## Limitations

- Guard-level locking complements — and cannot substitute for — server-side idempotency keys on external APIs (`arXiv:2609.29095`).
- Lock state is process-local per live agent session and expires after `lockTtlMs`.

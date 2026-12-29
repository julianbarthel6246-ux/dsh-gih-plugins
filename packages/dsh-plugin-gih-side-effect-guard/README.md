# `dsh-plugin-gih-side-effect-guard`

Independent DeepSeek Harness (`dsh 0.3.0-rc.4` / Cordis `4.2.1`) plugin for tri-state side-effect tracking and monotonic fail-closed duplicate-retry blocking with structured recovery guidance.

## What It Does

- Tracks guarded side-effect tools (`bash`, `pwsh`, `write`, `edit`, `apply_patch`, `mcp_*`, etc.) per agent in tri-state:
  - `CONFIRMED_APPLIED` — clean tool success
  - `CONFIRMED_NOT_APPLIED` — pre-dispatch abort, denial, or deterministic rejection
  - `UNKNOWN_OR_PARTIAL` — `TOOL_TIMEOUT`, post-dispatch `ABORTED`, `TOOL_OUTCOME_UNKNOWN`, or network/transport ambiguity
- Installs a **monotonic `ctx.tools.guard()`** (evaluated after `tools/pre-execute` and host approval; never weakens host `ctx.approval` or sandbox).
- Blocks immediate blind duplicate retries fail-closed (`SIDE_EFFECT_RETRY_BLOCKED`) **with actionable recovery instructions** naming read/reconcile tools (`read`, `glob`, `grep`, `web_fetch`, `job_list`, `job_output`) or a fresh `idempotency_key`.
- Emits **0 tokens** on healthy tool calls; emits 1 concise factual notice only when a call settles in `UNKNOWN_OR_PARTIAL`.
- Persists audit records via `appendPluginRecord(..., 'plugin:gih-guard/state', ...)` (`ignorable: true`) so uninstalling never breaks session replay.

## Install

```bash
dsh plugin --profile headless add dsh-plugin-gih-side-effect-guard
```

# Architecture: DeepSeek Harness (`0.3.0-rc.4`) & Cordis (`4.2.1`) Integration

All 4 plugins in `dsh-gih-plugins` are engineered strictly against verified primary-source APIs of `@deepseek-ai/cordis@4.2.1` and `@deepseek-ai/dsh-*@0.3.0-rc.4`.

## 1. Core Architectural Invariants

1. **Strict Independence (Zero Cross-Plugin Dependencies)**:
   - None of the 4 packages imports or depends on any sibling `dsh-plugin-gih-*` package.
   - Each package declares its own `package.json` `"dsh": { "manifestVersion": 1, "bundle": { "patch": "./cordis.patch.yml" } }` and `"engines": { "dsh": ">=0.3.0-rc.4 <0.5.0" }`.
2. **Cordis `4.2.1` Injection Discipline**:
   - `export const inject = [...]` declares **only required** services (Cordis `4.2.1` has no `{ optional }` split on `inject`).
   - Optional services (such as `sessionProjections` in `dsh-plugin-gih-telemetry`) are resolved opportunistically via nested `ctx.inject(['sessionProjections'], ...)` so every plugin boots cleanly under arbitrary load order even in minimal profiles.
3. **Monotonic Safety Floor (`ctx.tools.guard`)**:
   - In `@deepseek-ai/dsh-tools`, `tools/pre-execute` uses Cordis `waterfall` dispatch: returning `{ kind: 'allow' }` without calling `await next()` would short-circuit downstream gates (such as `@deepseek-ai/dsh-experimental-auto-review`).
   - Therefore:
     - All `tools/post-execute` and `agent/pre-step` waterfall listeners ALWAYS delegate via `await next()` unless enforcing an explicit hard brake.
     - `dsh-plugin-gih-side-effect-guard` registers its fail-closed retry blocker via **`ctx.tools.guard()`**, which runs **after** every `tools/pre-execute` listener and host approval resolution, and is **monotonic** (returning a denial or `undefined` — no listener order can turn a denial back into permission).
4. **Uninstall-Safe Persistence (`appendPluginRecord`)**:
   - `@deepseek-ai/dsh-session` enforces a build-static `KNOWN_SESSION_EVENT_TYPES` whitelist and refuses to open logs containing unrecognized non-ignorable event types.
   - Every durable record written by these plugins uses `appendPluginRecord(session, 'plugin:<ns>/<name>', data)` from `@deepseek-ai/dsh-session-store`, which stamps `ignorable: true`. Uninstalling any plugin leaves historical sessions 100% replayable (`checkSessionLog`).
   - Because `Session.append` rejects synchronous reentrant appends inside a `session/event` publication boundary, plugins appending records in response to `session/event` defer the write via `queueMicrotask(...)`.
5. **Per-Agent State Isolation & HMR Disposal**:
   - Per-agent runtime state is stored in `WeakMap<Agent, ...>` (or `WeakMap<Session, ...>`), preventing cross-contamination across sibling agents or subagents, and cleaned up on `agent/disposed` / `session/disposed` and `ctx.effect(...)` teardown.
   - All `emit` listeners (`tools/result`, `session/event`, `agent/disposed`, `session/disposed`) are wrapped in `try/catch` so observer errors never disrupt sibling listeners or the agent loop.
6. **Declarative Static YAML Only (Zero `!!js`)**:
   - Although `@deepseek-ai/cordis-plugin-include` supports `!!js` YAML expressions, all `cordis.patch.yml` and `patches/*.yml` files in this repository are strictly static declarative YAML, enforced by `scripts/verify-repo.mjs`.

## 2. Exact DSH Hook Map by Plugin

| Plugin | Required `inject` | Hooks / APIs Used | Model-Visible Writes |
| --- | --- | --- | --- |
| `dsh-plugin-gih-side-effect-guard` | `['tools']` | `ctx.tools.guard()`, `tools/post-execute`, `tools/result`, `appendPluginRecord` | 0 on healthy calls; 1 terse notice on `UNKNOWN_OR_PARTIAL` + denial recovery text on blind duplicate retry |
| `dsh-plugin-gih-compute-brake` | `['tools', 'agents']` | `session/event`, `tools/post-execute`, `agent/pre-step`, `agent/disposed`, `agent.cancel`, `appendPluginRecord` | 0 below threshold; 1 factual line at soft threshold; `{ kind: 'reject' }` at hard cap |
| `dsh-plugin-gih-perception` | `['tools', 'agents']` | `ctx.tools.register` (`gih_watch`, `gih_unwatch`), `agent/pre-step`, `tools/post-execute` (optional), `agent/disposed`, `appendPluginRecord` | 0 when unchanged; 1 content-free structural delta line on change; optional untrusted-tool provenance marker |
| `dsh-plugin-gih-telemetry` | `['tools', 'sessions']` | `tools/result`, `session/created`, `session/event`, `session/disposed`, `appendPluginRecord`, optional `ctx.inject(['sessionProjections'], ...)` | **0** (strictly passive) |

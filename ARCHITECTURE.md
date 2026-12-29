# Architecture: DeepSeek Harness (`0.3.0-rc.4`) & Cordis (`4.2.1`) Integration

All 4 plugins in `dsh-gih-plugins` are engineered strictly against primary-source contracts of `@deepseek-ai/cordis@4.2.1` and `@deepseek-ai/dsh-*@0.3.0-rc.4`.

## 1. Core Architectural Invariants

1. **Strict Plugin Independence**:
   - None of the 4 packages imports or depends on any sibling `dsh-plugin-gih-*` package.
   - Each package declares its own `package.json` `"icon": "./icon.svg"`, `"engines": { "dsh": ">=0.3.0-rc.4 <0.5.0" }`, and `"dsh": { "manifestVersion": 1, "bundle": { "patch": "./cordis.patch.yml", "listedByDefault": true } }`.
2. **Cordis `4.2.1` Injection Discipline**:
   - `export const inject = [...]` lists **only required** services (Cordis `4.2.1` has no `{ optional }` split on `inject`).
   - Optional services (such as `sessionProjections` in `dsh-plugin-gih-telemetry`) are resolved opportunistically via nested `ctx.inject(['sessionProjections'], ...)` so every plugin boots cleanly under arbitrary load order even in minimal profiles.
3. **Monotonic Safety Floor (`ctx.tools.guard`)**:
   - In `@deepseek-ai/dsh-tools`, `tools/pre-execute` uses Cordis `waterfall` dispatch: returning `{ kind: 'allow' }` without calling `await next()` would short-circuit downstream gates (such as `@deepseek-ai/dsh-experimental-auto-review`).
   - Accordingly:
     - Every `tools/post-execute` and `agent/pre-step` waterfall listener delegates via `await next()` unless enforcing an explicit hard brake.
     - `dsh-plugin-gih-side-effect-guard` registers its fail-closed retry blocker via **`ctx.tools.guard()`**, which evaluates **after** `tools/pre-execute` and host approval resolution, and is **monotonic** (returning a denial or `undefined` — listener ordering can never convert a denial back into permission).
4. **Uninstall-Safe Persistence & Reentrancy Safety (`appendPluginRecord`)**:
   - `@deepseek-ai/dsh-session` enforces a build-static `KNOWN_SESSION_EVENT_TYPES` whitelist and rejects logs containing unrecognized non-ignorable event types.
   - Every durable record written by these plugins uses `appendPluginRecord(session, 'plugin:<ns>/<name>', data)` from `@deepseek-ai/dsh-session-store`, which sets `ignorable: true`. Uninstalling any plugin leaves historical sessions 100% replayable (`checkSessionLog`).
   - Because `Session.append` rejects synchronous reentrant appends inside a `session/event` publication boundary, plugins appending records or draining agent inboxes in response to `session/event` defer those writes via `queueMicrotask(...)` (aborting immediately via `agent.cancel(..., { keepInbox: true })` before clearing the inbox on the next microtask).
5. **Per-Agent State Isolation & HMR Disposal**:
   - Runtime state is keyed in `WeakMap<Agent, ...>` or `WeakMap<Session, ...>`, isolating sibling agents and subagents, and cleaned up on `agent/disposed` / `session/disposed` and `ctx.effect(...)` teardown.
   - All `emit` listeners (`tools/result`, `session/created`, `session/event`, `agent/disposed`, `session/disposed`) are wrapped in `try/catch` so observer errors never disrupt sibling listeners or the agent loop.
6. **Declarative Static YAML & Format-1 Market Validation**:
   - All `cordis.patch.yml` and `patches/*.yml` files are strictly static declarative YAML (zero `!!js` tags, zero `- insert:` blocks in `patches/*.yml` overlays).
   - [`market/index.json`](./market/index.json) conforms to DeepSeek Harness Plugin Market Format 1 and is validated in CI directly through `@deepseek-ai/dsh-plugin-market-index`.

## 2. Exact DSH Hook Map by Plugin

| Plugin | Required `inject` | Hooks / APIs Used | Model-Visible Writes |
| --- | --- | --- | --- |
| `dsh-plugin-gih-side-effect-guard` | `['tools']` | `ctx.tools.guard()`, `tools/post-execute`, `tools/result`, optional `agent/disposed`, `appendPluginRecord` | 0 on healthy calls; 1 terse notice on `UNKNOWN_OR_PARTIAL` + denial recovery text on blind duplicate retry |
| `dsh-plugin-gih-compute-brake` | `['tools', 'agents']` | `session/event`, `tools/post-execute`, `agent/pre-step`, `agent/disposed`, `agent.cancel`, `agent.inbox.clear`, `appendPluginRecord` | 0 below threshold; 1 factual line at soft threshold; `{ kind: 'reject' }` at hard cap |
| `dsh-plugin-gih-perception` | `['tools', 'agents']` | `ctx.tools.register` (`gih_watch`, `gih_unwatch`), `agent/pre-step`, `tools/post-execute` (optional), `agent/disposed`, `appendPluginRecord` | 0 when unchanged; 1 content-free structural delta line on change; optional untrusted-tool provenance marker |
| `dsh-plugin-gih-telemetry` | `['tools', 'sessions']` | `tools/result`, `session/created`, `session/event`, `session/disposed`, `appendPluginRecord`, optional `ctx.inject(['sessionProjections'], ...)` | **0** (strictly passive) |

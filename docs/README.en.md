# GIH-DSH

**Let the model choose which tools to use, what organization mechanisms to borrow, and how to adapt on demand.**

A community plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · `3.4.0` · [简体中文](../README.md) · [Release 3.4.0](RELEASE-3.4.0.md) · [Changelog](../CHANGELOG.md) · [MIT](../LICENSE)

> **Intended Fit (Hypothesis)**: We hypothesize that GIH-DSH is best suited for **complex multi-step tasks** that benefit from on-demand tool discovery, independent verification, or parallel decomposition (such as planning, multi-table analysis, code/spec reviews, and multi-perspective checks). Simple questions and single-step tasks can still be answered directly with zero GIH tool calls. This positioning reflects architectural design and has not been benchmarked at scale on paid live LLMs; we make no speedup, accuracy, or cost claims.

The model can answer directly, discover an unfamiliar tool, or ask another participant to check a specific result. Optional reviews distinguish an opinion from receipt of the assigned version and from a reproducible match on the same input. A challenge alone cannot establish that an answer is wrong.

## Three Work Modes & Five Resource Preferences

Configure one 3-way work mode (`workMode`) and five resource preferences (`resourcePreference`: `economy` / `balanced` / `time` / `quality` / `time_quality` via dual-select in either click order) in the DSH plugin settings panel:

| Mode | `workMode` | Initial GIH Entry Tools | Intended Use |
|---|---|---|---|
| **Autonomous** | `autonomous` | **1** (`cap_discover`) | Minimal start; model answers directly or discovers/enables tools on demand |
| **Assisted** | `assisted` | **3** (`cap_discover`, `cap_inspect`, `org_manage`) | Low schema overhead while keeping contract inspection and tool toggling |
| **Guided (Default & Recommended)** | `guided` | **9** (all GIH meta-tools) | Full GIH toolset upfront with optional, non-mandatory navigation |

- **Defaults**: `workMode: "guided"` (recommended), `resourcePreference: "balanced"`, `orientation: "on"`, `externalSuggestions: "onDemand"`, `advisorSuggestions: "onDemand"`, `diagnostics: "summary"`, `maxManagedConcurrent: 10`.
- **Zero forced startup workflows**: No hardcoded visual/domain keyword routers; simple questions or explicit no-tool requests finish in 0 GIH tool calls. Legacy `enableProactiveHints: false` (without explicit `orientation: "on"`) and `injectL0Overview: false` stay silent.
- **User-skill precedence**: Bundled skills register through DSH `skills.registerProvider` at `BUNDLED_SKILL_RANK = 600` so user/project same-name skills are never overwritten or deleted.
- **Backward-compatible config precedence**: `off` > `workMode` > `bootstrapMode` > `minimalBootstrap` > default `guided` (legacy `dual` stays supported with a notice; explicit `false` flags act as ceilings).

## Core features

1. **Minimal Bootstrap Core, Preferences & Native Settings UI**: Pure `resolveMode(config)` in `src/work-mode.js`, real DSH `Config` (`.volatile()`), and compiled browser factory `lib/client.js` mounted in `plugins.bundle.config` (`@gih-dsh/bundle`).
2. **Unified `cap_discover` Views & Honest Retrieval**: Four views (`tools`, `opportunities`, `methods`, `external`), cursor bound to view/filters/catalog revision (`STALE_CURSOR`), BM25 + phrase + exact-ID ranking with non-empty `matchReasons`, zero-match refusal without fabricated recommendations, and **12 cross-domain read-only method cards** (`executable: false`).
3. **Host-Observed External Web Source Ledger**: `view: "external"` checks native `web_search` / `web_fetch` readiness with zero network calls; host-observed results are sanitized (stripping sensitive query params, rejecting non-`http:`/`https:` schemes, quarantining EN/ZH prompt injection) and strictly separated from execution `traceId`s.
4. **Managed Parallel Batches, Write-Conflict Guard & Read-Only Reports**: `preview_batch` / `reserve_batch` / `release_batch` enforce cross-platform canonical write-set disjointness, fail-closed `readOnlyRequired` isolation checks, shared root-subtree `ResourceAccount` budgets (`subagents.rootOf` / `capacityOf`), and monotonic `firstPreviewMs` / `firstQualifiedDeliveryMs` qualification windows in read-only `session_report`.
5. **Modular Human Organization Knowledge, Challengeable Experience & Optional Reviews**: **115 organization forms**, **53 modular mechanisms** (9 core concurrency/verification mechanisms annotated with time/cost/conflict/reclaim semantics), **40 anti-patterns**, challenge/refute/forget experience lifecycle, and v2 multi-agent plans with host-backed optional peer reviews.
6. **Native Execution Control, Subagent Correlation, Peer Coexistence & `/gih-status` (v3.4)**: Default `runtimeIntegration: "observe"` (opt-in `"protect"` for `write`/`edit`/`apply_patch` mutexes, `reserve_batch` leases, TOCTOU `C16` re-check, and post-verify `C10` staleness; `shell`/`remote` explicitly `not_covered`), `AsyncLocalStorage` zero-GIH-mention subagent correlation (Path A) and `prepare_native_batch` (Path B), `P1` conflict-safe auto-renaming (`toolNaming: "auto" | "prefixed"`) plus read-only `gih.peer.v1` interop, bounded `gih:runtime` hints (`<=320B`, max 2/task, 6-step cooldown), opt-in `projectMemory: "project"` via DSH `storage.domain` (default `"off"`), and the human-only `/gih-status` command.

## Install & Rollback

For Native mode in DSH `0.3.0-rc.5` or `0.4.0-rc.2` with pnpm, select the profile you use. The following example targets `headless`:

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.4.0
dsh --profile headless --dump-config
```

To roll back to `3.3.1`, remove `@gih-dsh/bundle` and reinstall `@gih-dsh/bundle@3.3.1` in the same profile after restoring your previous config.

## Real-world A/B Showcase: Pelican on a Bicycle (v3.0.3 Historical Run)

In a single-run Windows Desktop comparison using `DeepSeek-V4.1-Flash Max` on the same single-file HTML/CSS/SVG prompt, the [GIH run](../examples/showcase/pelican-bicycle/with-gih.html) (`68.1 KB / 1,670 lines`) added **2-bone inverse-kinematics pedaling**, a **synthesized Web Audio double bell**, **container queries**, `prefers-reduced-motion`, and caught headline/tail overlap plus paused sub-animations — compared with the [baseline](../examples/showcase/pelican-bicycle/baseline.html) (`45.7 KB / 1,015 lines`, CSS breeze toggle only), at higher time/token cost (`17m07s / 64 steps / ¥1.558` vs `9m53s / 37 steps / ¥0.8706`). [Full comparison & notes →](../examples/showcase/pelican-bicycle/README.md)

## Scope and Verification

There are **12 optional local tools**, **200 tool references**, **12 cross-domain method cards**, **115 organization forms**, **53 modular mechanisms**, and **40 anti-patterns**. A catalog match never grants access; `cap_dry_run` checks structure (`executed: false`) without executing computation; saving an organization plan or reserving a batch spawns no agents.

Run `npm run build:client` once before `npm run verify` in a full Git clone with development dependencies installed: `src/client.js` stays readable ESM for Node tests, while DSH loads the generated CommonJS factory at `lib/client.js` (rebuilt automatically by `prepack` on `npm pack` / `npm publish`). See [Release 3.4.0](RELEASE-3.4.0.md) and [Release 3.3.1](RELEASE-3.3.1.md) for the verified scope, dual-host matrix (`0.3.0-rc.5` & `0.4.0-rc.2`), and explicit limitations (no online paid-LLM benchmark claims).

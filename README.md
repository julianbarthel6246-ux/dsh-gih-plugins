# dsh-gih-plugins

> **Expand what intelligence can do; never prescribe how it must run.**

[中文文档](./README.zh-CN.md) | [Architecture](./ARCHITECTURE.md) | [Verified Citations](./CITATIONS.md) | [Contributing](./CONTRIBUTING.md)

`dsh-gih-plugins` is a collection of **4 strictly independent, composable, replaceable, and uninstallable DeepSeek Harness (`dsh 0.3.0-rc.4` / Cordis `4.2.1`) runtime plugins** distilled from empirical agent-harness research (General Intelligence Harness, GIH).

There are **zero prompt skills**, **zero unified cognitive workflows**, and **zero cross-plugin dependencies**. Every plugin adds one concrete runtime capability or research instrument, injects **zero extra tokens on healthy turns**, and can be toggled off via `--patch` or uninstalled cleanly without breaking session replay.

---

## The 4 Independent Plugins

| Package | What It Adds to DeepSeek Harness | Healthy-Turn Token Overhead | Uninstall / Replay Safety |
| --- | --- | --- | --- |
| [`dsh-plugin-gih-side-effect-guard`](./packages/dsh-plugin-gih-side-effect-guard) | Tri-state side-effect tracking (`CONFIRMED_APPLIED` / `CONFIRMED_NOT_APPLIED` / `UNKNOWN_OR_PARTIAL`), monotonic `ctx.tools.guard()` fail-closed duplicate-retry blocker with structured compliant recovery guidance | **0 tokens** (1 terse notice only on `UNKNOWN_OR_PARTIAL`) | `appendPluginRecord` (`ignorable: true`) |
| [`dsh-plugin-gih-compute-brake`](./packages/dsh-plugin-gih-compute-brake) | Non-identical stagnation detection (varied failing streaks, `A<->B` oscillation, same-file edit churn), external BATS budgets (`maxSteps`, `maxToolCalls`, `maxTotalTokens`, `maxReasoningTokens`), and `served_model` drift guard | **0 tokens** (1 factual line at soft threshold; clean `agent/pre-step` reject at hard cap) | `appendPluginRecord` (`ignorable: true`) |
| [`dsh-plugin-gih-perception`](./packages/dsh-plugin-gih-perception) | Model-controlled workspace watches (`gih_watch` / `gih_unwatch`) emitting strictly content-free structural deltas (`sha`, line count) + optional untrusted-source provenance boundary tagger | **0 idle tokens** (0 messages when unchanged; never inlines file body) | `appendPluginRecord` (`ignorable: true`) |
| [`dsh-plugin-gih-telemetry`](./packages/dsh-plugin-gih-telemetry) | 100% passive research & A/B ablation recorder (`verifiedSkillReads`, interventions, `servedModels`, disjoint token/reasoning usage, `healthyZeroOverheadRatio`, CQRS projection + JSONL sink) | **Strictly 0 tokens, 0 tools, 0 prompt edits** | `appendPluginRecord` (`ignorable: true`) |

---

## What DeepSeek Harness Already Ships (Why We Did Not Rebuild It)

Before writing a single line of plugin code, we audited the `@deepseek-ai/*` packages shipped in `dsh 0.3.0-rc.4`. Every plugin here fills a **verified gap** rather than duplicating DSH core:

- **Identical repeat-tool detection**: already shipped in `@deepseek-ai/dsh-repeat-tool-reminder` (`gih-compute-brake` complements it by catching *non-identical* failure streaks, `A<->B` oscillation, same-file edit churn, and external budgets).
- **Filesystem read-before-edit & no-clobber**: already shipped in `@deepseek-ai/dsh-fs-observation-policy` (`gih-side-effect-guard` focuses on post-timeout/post-abort tri-state locks across shell/mutating/MCP tools).
- **Context spilling, tool-result pruning, image offload, compaction & token metering**: already shipped in `@deepseek-ai/dsh-spill*`, `@deepseek-ai/dsh-compaction-*`, and `@deepseek-ai/dsh-token-meter`.
- **Cross-session search**: already shipped in `@deepseek-ai/dsh-experimental-session-search` (`@deepseek-ai/dsh-session-query-sqlite`).
- **Pre-hoc dynamic model router**: deliberately omitted — empirical benchmarks show pre-hoc routers fail to beat random two-model baselines (`arXiv:2610.02762`).

---

## Quickstart

### 1. Install Any Single Plugin into a `dsh` Profile

Each package declares `"dsh": { "manifestVersion": 1, "bundle": { "patch": "./cordis.patch.yml" } }` and `"engines": { "dsh": ">=0.3.0-rc.4 <0.5.0" }`:

```bash
# Install one plugin independently into your profile
dsh plugin --profile headless add dsh-plugin-gih-side-effect-guard

# Or install directly from a local checkout
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-compute-brake

# Uninstall cleanly at any time (session replay remains 100% intact)
dsh plugin --profile headless remove dsh-plugin-gih-side-effect-guard
```

### 2. Paired A/B Ablation via `--patch` Overlays (No Profile Re-Editing)

After installing the plugins you want to test (Step 1), use the static declarative YAML overlays in [`patches/`](./patches/) (all **zero `!!js` tags**) to toggle installed plugin entries on or off per run without mutating your profile configuration:

```bash
# Baseline (all 4 installed plugins disabled)
dsh headless --json --patch ./patches/all-off.yml "run the test suite"

# Isolate a single installed plugin
dsh headless --json --patch ./patches/guard-only.yml "run the test suite"
dsh headless --json --patch ./patches/brake-only.yml "run the test suite"
dsh headless --json --patch ./patches/perception-only.yml "run the test suite"
dsh headless --json --patch ./patches/telemetry-only.yml "run the test suite"

# All 4 enabled together
dsh headless --json --patch ./patches/all-on.yml "run the test suite"

# Compare paired OFF vs ON JSONL benchmark rows (each row carries taskId + passed/score
# attached by your task runner alongside the gih-telemetry metrics fields)
node scripts/compare-ab-runs.mjs --off ./off.jsonl --on ./on.jsonl
```

### 3. Build, Typecheck & Test Locally

```bash
pnpm install
pnpm run build
pnpm run typecheck
pnpm test
pnpm run verify
```

---

## Honest Limitations & Graduation Philosophy

- **Empirical Status**: Every plugin is verified with unit tests, real `@deepseek-ai/cordis@4.2.1` + `@deepseek-ai/dsh-*@0.3.0-rc.4` integration tests, fault-injection tests, and live `dsh headless --patch ... --dump-config` composition checks. Live multi-model benchmark lift on production repositories remains an empirical hypothesis to test via paired `--patch` A/B runs (`scripts/compare-ab-runs.mjs`).
- **Built to Be Outgrown**: If a newer model achieves near-ceiling performance with `all-off.yml` (`GRADUATION_CANDIDATE` in `compare-ab-runs.mjs`) or a plugin adds token overhead without measurable lift (`REGRESS`), **disable or uninstall that plugin**. Harness components earn their keep empirically, not permanently (`arXiv:2612.05657`, `arXiv:2611.22525`, `arXiv:2612.38463`).

## License

MIT — see [LICENSE](./LICENSE).

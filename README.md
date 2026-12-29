<p align="center">
  <img src="./assets/banner.svg" alt="dsh-gih-plugins — Independent Runtime Plugins for DeepSeek Harness" width="100%" />
</p>

<p align="center">
  <strong>Give agents honest runtime affordances — never prescribe how intelligence must think.</strong>
</p>

<p align="center">
  <a href="https://github.com/julianbarthel6246-ux/dsh-gih-plugins/actions/workflows/ci.yml"><img src="https://github.com/julianbarthel6246-ux/dsh-gih-plugins/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/julianbarthel6246-ux/dsh-gih-plugins/releases"><img src="https://img.shields.io/badge/release-v0.2.0-38bdf8" alt="Release v0.2.0" /></a>
  <img src="https://img.shields.io/badge/dsh-%3E%3D0.3.0--rc.4%20%3C0.5.0-818cf8" alt="DSH Compatibility" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-34d399" alt="MIT License" /></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./ARCHITECTURE.md">Architecture</a> · <a href="./CITATIONS.md">Verified Citations</a> · <a href="./CHANGELOG.md">Changelog</a>
</p>

---

`dsh-gih-plugins` ships **4 strictly independent, composable, replaceable, and uninstallable runtime plugins** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh 0.3.0-rc.4` / Cordis `4.2.1`), distilled from empirical agent-harness research (*General Intelligence Harness*, GIH).

- **Zero prompt skills or cognitive workflows** — no system-prompt lectures, no mandatory planning rituals.
- **Zero tokens on healthy turns** — hooks stay silent until an actual fault, threshold, or model-requested watch fires.
- **Zero cross-plugin coupling** — install one, any subset, or all four; every package builds, runs, disables, and uninstalls alone.
- **Replay-safe by construction** — durable records use `appendPluginRecord(..., { ignorable: true })` so uninstalling never breaks historical session logs.

---

## The 4 Independent Plugins

| Plugin | What It Solves | Primary DSH Hooks | Healthy-Turn Cost | Uninstall Safety |
| --- | --- | --- | --- | --- |
| [`dsh-plugin-gih-side-effect-guard`](./packages/dsh-plugin-gih-side-effect-guard) | Tracks side-effecting calls in tri-state (`CONFIRMED_APPLIED` / `CONFIRMED_NOT_APPLIED` / `UNKNOWN_OR_PARTIAL`), blocks blind duplicate retries fail-closed after timeouts/aborts, and gives structured reconciliation guidance | `ctx.tools.guard()`, `tools/post-execute`, `tools/result` | **0 tokens** (1 terse notice only on `UNKNOWN_OR_PARTIAL`) | Replay-safe |
| [`dsh-plugin-gih-compute-brake`](./packages/dsh-plugin-gih-compute-brake) | Catches *non-identical* stagnation (varied failure streaks, stagnant `A<->B` loops, same-file edit churn), enforces external BATS step/tool/token/reasoning budgets, and guards `served_model` drift | `session/event`, `tools/post-execute`, `agent/pre-step` | **0 tokens** (1 factual line at soft threshold; clean reject at hard cap) | Replay-safe |
| [`dsh-plugin-gih-perception`](./packages/dsh-plugin-gih-perception) | Registers `gih_watch` / `gih_unwatch` for workspace-contained files & globs emitting content-free structural deltas (`sha`, line count) + optional untrusted-tool provenance boundary markers | `ctx.tools.register()`, `agent/pre-step`, `tools/post-execute` | **0 idle tokens** (never inlines file contents) | Replay-safe |
| [`dsh-plugin-gih-telemetry`](./packages/dsh-plugin-gih-telemetry) | 100% passive A/B ablation recorder tracking `verifiedSkillReads`, deduplicated plugin interventions, `servedModels`, disjoint token/reasoning usage, `healthyZeroOverheadRatio`, CQRS projection & JSONL sink | `tools/result`, `session/event`, `sessionProjections` | **Strictly 0 tokens, 0 tools, 0 prompt edits** | Replay-safe |

---

## Install & Evaluate

### Option 1: DeepSeek Harness Discover Market (1-Click)

This repository publishes a validated native **Format-1 Plugin Market Index** ([`market/index.json`](./market/index.json)), verified in CI directly against `@deepseek-ai/dsh-plugin-market-index`.

In DeepSeek Harness Web UI, open **Plugins → Discover → Add Index** and paste:

```text
https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json
```

All four plugins appear with bilingual descriptions, vector icons, and pinned Git install targets so you can install or uninstall each plugin individually in one click.

### Option 2: CLI Per-Plugin Install

Install only the plugin(s) you actually need into a `dsh` profile:

```bash
# Install from a local checkout (replace with any single package directory)
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-side-effect-guard
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-compute-brake
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-perception
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-telemetry

# Or install a single plugin directly from Git (pin a release commit SHA for reproducibility)
dsh plugin --profile headless add "git+https://github.com/julianbarthel6246-ux/dsh-gih-plugins.git#<commit-sha>&path:/packages/dsh-plugin-gih-side-effect-guard"

# Uninstall cleanly at any time — historical sessions remain 100% replayable
dsh plugin --profile headless remove dsh-plugin-gih-side-effect-guard
```

### Option 3: Paired ON/OFF A/B Evaluation via `--patch`

After installing the plugins you want to test, use the static declarative YAML overlays in [`patches/`](./patches/) (strictly **zero `!!js` tags**) to toggle installed entries per run without editing your profile config:

```bash
# Baseline (all 4 installed plugins disabled)
dsh headless --json --patch ./patches/all-off.yml "run the test suite"

# Isolate one plugin at a time
dsh headless --json --patch ./patches/guard-only.yml "run the test suite"
dsh headless --json --patch ./patches/brake-only.yml "run the test suite"
dsh headless --json --patch ./patches/perception-only.yml "run the test suite"
dsh headless --json --patch ./patches/telemetry-only.yml "run the test suite"

# Enable all 4 together
dsh headless --json --patch ./patches/all-on.yml "run the test suite"
```

To score paired runs, have your benchmark harness attach `taskId` and `passed` (boolean) or `score` (number) to each exported `gih-telemetry` JSONL row, then compare:

```bash
node scripts/compare-ab-runs.mjs --off ./off.jsonl --on ./on.jsonl
```

The comparator checks `served_model` consistency across arms and classifies each plugin as `RETAIN`, `GRADUATION_CANDIDATE`, `REGRESS`, `INVALID_MODEL_DRIFT`, or `INCONCLUSIVE`.

---

## Why Only 4 Plugins? (What DSH Already Ships & What We Cut)

Before writing any code, we audited the `@deepseek-ai/*` packages shipped in `dsh 0.3.0-rc.4` to make sure we only build genuine, unaddressed gaps:

- **Identical repeat-tool detection** → already shipped in `@deepseek-ai/dsh-repeat-tool-reminder` (`gih-compute-brake` complements it on *non-identical* failure streaks, stagnant alternation, same-file edit churn, and hard budgets).
- **Read-before-edit & filesystem no-clobber** → already shipped in `@deepseek-ai/dsh-fs-observation-policy` (`gih-side-effect-guard` targets ambiguous timeout/abort side effects across shell, deploy, and MCP tools).
- **Context spilling, tool-result pruning, compaction & token metering** → already shipped in `@deepseek-ai/dsh-spill*`, `@deepseek-ai/dsh-compaction-*`, and `@deepseek-ai/dsh-token-meter`.
- **Cross-session search** → already shipped in `@deepseek-ai/dsh-experimental-session-search`.
- **Pre-hoc dynamic model router** → intentionally excluded; empirical benchmarks show pre-hoc routers fail to beat matched-cost random baselines ([`arXiv:2610.02762`](./CITATIONS.md)).

---

## Known Boundaries & When to Uninstall

- **What is verified today**: Every plugin passes unit tests, real `@deepseek-ai/cordis@4.2.1` + `@deepseek-ai/dsh-*@0.3.0-rc.4` integration & fault-injection tests (including real `AgentLoop` inbox draining), live 6-overlay `dsh headless --patch ... --dump-config` checks, and official Format-1 market index validation.
- **What remains an empirical hypothesis**: End-to-end lift on your specific repositories and model family must be measured via paired `--patch` ON/OFF runs, not assumed from unit tests.
- **Designed to be outgrown**: If a stronger model already solves your tasks cleanly under `all-off.yml` (`GRADUATION_CANDIDATE`), or a plugin adds token/step cost without measurable lift (`REGRESS`), **turn it off or uninstall it**. Harness mechanisms earn their keep empirically, not permanently ([`CITATIONS.md`](./CITATIONS.md)).

---

## Local Development

```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
pnpm test
pnpm run verify
```

## License

MIT — see [LICENSE](./LICENSE).

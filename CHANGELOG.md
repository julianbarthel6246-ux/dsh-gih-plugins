# Changelog

## 0.1.0 (2026-12-29)

Initial open-source release of 4 strictly independent DeepSeek Harness (`dsh 0.3.0-rc.4` / Cordis `4.2.1`) runtime plugins:

- **`dsh-plugin-gih-side-effect-guard`**: Tri-state side-effect tracker (`CONFIRMED_APPLIED` / `CONFIRMED_NOT_APPLIED` / `UNKNOWN_OR_PARTIAL`), monotonic `ctx.tools.guard()` fail-closed duplicate-retry blocker with structured recovery guidance, and uninstall-safe `plugin:gih-guard/state` persistence.
- **`dsh-plugin-gih-compute-brake`**: Non-identical consecutive failure streak, `A<->B` oscillation, and same-file edit churn detector + external BATS budget governor (`maxSteps`, `maxToolCalls`, `maxTotalTokens`, `maxReasoningTokens`) + `served_model` drift guard.
- **`dsh-plugin-gih-perception`**: Workspace-contained `gih_watch` / `gih_unwatch` tools with zero idle tokens and content-free structural deltas + optional untrusted-source provenance boundary tagger.
- **`dsh-plugin-gih-telemetry`**: 100% passive zero-token A/B ablation recorder (`verifiedSkillReads`, plugin interventions, `servedModels`, disjoint token/reasoning usage, `healthyZeroOverheadRatio`, CQRS projection + JSONL sink) paired with `scripts/compare-ab-runs.mjs`.
- **Static A/B Patch Overlays**: `patches/{all-on,all-off,guard-only,brake-only,perception-only,telemetry-only}.yml` (zero `!!js` tags).

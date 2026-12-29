# Changelog

## 0.2.1 (2026-12-29)

Zero-build Git installation support for DeepSeek Harness community plugin markets:

- Committed deterministic, LF-normalized compiled ESM build output (`lib/*.js` + `lib/*.d.ts`, with `sourceMap: false` and `declarationMap: false`) directly inside each of the 4 plugin packages so `dsh plugin add` from pinned Git commits installs cleanly without executing build scripts.
- Added `.gitattributes` LF normalization and a CI drift gate (`git diff --ignore-space-at-eol --exit-code -- packages/*/lib`), and extended `scripts/verify-repo.mjs` to validate compiled `lib/` presence, absence of `.map` files, and zero local paths/secrets in compiled output.

## 0.2.0 (2026-12-29)

Hardening, code-elegance refinement, bilingual documentation polish, and native DeepSeek Harness Plugin Market support:

- **DeepSeek Harness Format-1 Plugin Market**:
  - Added [`market/index.json`](./market/index.json) validated directly through `@deepseek-ai/dsh-plugin-market-index` (bilingual `en` + `zh-cn` metadata, relative vector icons, pinned Git install specs).
  - Added minimalist SVG vector icons (`market/icons/*.svg`, per-package `icon.svg`) and repository banner (`assets/banner.svg`), plus `scripts/sync-market-commit.mjs` for release commit pinning.
  - Enriched all 4 `packages/*/package.json` manifests with verified `icon`, `author`, `repository.directory`, `homepage`, `bugs`, and `dsh-plugin` keywords.
- **Runtime Hardening & Regression Fixes**:
  - `dsh-plugin-gih-compute-brake`: refined `isOscillating()` to ignore productive distinct-target passing `edit<->bash` / `grep<->read` loops; unblocked stagnation hard-stops on fresh human turns; deferred `agent.cancel(..., { keepInbox: false })` + `agent.inbox.clear()` outside `session/event` publication to eliminate reentrant `Session.append` warnings; ensured soft model drift never skips budget accounting; added `apply_patch` unified diff file-path extraction.
  - `dsh-plugin-gih-perception`: closed ancestor symlink/junction escape on non-existent watch targets; allowed valid dot-prefixed filenames (`..env`); bounded `globToRegExp` against ReDoS and capped synchronous traversal depth/visited entries; canonicalized subscribe/unsubscribe paths and fixed duplicate non-existent file `matchedCount`.
  - `dsh-plugin-gih-side-effect-guard`: added cycle-safe & `BigInt`-safe argument hashing, narrowed ambiguity phrase matching, enforced Lamport causal dispatch ordering so same-batch parallel reads cannot wipe newly created locks, and added eager `agent/disposed` cleanup.
  - `dsh-plugin-gih-telemetry`: deduplicated intervention counts by `UserMessage.id` across `tools/result` + `user/message`, added resumed-session cumulative seeding via `session.readEvents`, and switched optional `sessionProjections` registration to nested `ctx.inject` for arbitrary load order.
  - `patches/*.yml` & CI: converted all overlay patches to in-place entry toggles (zero duplicate `- insert:` blocks), pinned pnpm v11 with `--frozen-lockfile` in CI, and added `tests/market-index.test.mjs`.

## 0.1.0 (2026-12-29)

Initial open-source release of 4 strictly independent DeepSeek Harness (`dsh 0.3.0-rc.4` / Cordis `4.2.1`) runtime plugins:

- **`dsh-plugin-gih-side-effect-guard`**: Tri-state side-effect tracker (`CONFIRMED_APPLIED` / `CONFIRMED_NOT_APPLIED` / `UNKNOWN_OR_PARTIAL`), monotonic `ctx.tools.guard()` fail-closed duplicate-retry blocker with structured recovery guidance, and uninstall-safe `plugin:gih-guard/state` persistence.
- **`dsh-plugin-gih-compute-brake`**: Non-identical consecutive failure streak, `A<->B` oscillation, and same-file edit churn detector + external BATS budget governor (`maxSteps`, `maxToolCalls`, `maxTotalTokens`, `maxReasoningTokens`) + `served_model` drift guard.
- **`dsh-plugin-gih-perception`**: Workspace-contained `gih_watch` / `gih_unwatch` tools with zero idle tokens and content-free structural deltas + optional untrusted-source provenance boundary tagger.
- **`dsh-plugin-gih-telemetry`**: 100% passive zero-token A/B ablation recorder (`verifiedSkillReads`, plugin interventions, `servedModels`, disjoint token/reasoning usage, `healthyZeroOverheadRatio`, CQRS projection + JSONL sink) paired with `scripts/compare-ab-runs.mjs`.
- **Static A/B Patch Overlays**: `patches/{all-on,all-off,guard-only,brake-only,perception-only,telemetry-only}.yml` (zero `!!js` tags).

# GIH-DSH

**Let the model choose which tools to use, what organization mechanisms to borrow, and how to adapt on demand.**

A community plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · `3.2.1` · [简体中文](../README.md) · [Migration](V3.2_MIGRATION_GUIDE.md) · [MIT](../LICENSE)

The model can answer directly, discover an unfamiliar tool, or ask another participant to check a specific result. Optional reviews distinguish an opinion from receipt of the assigned version and from a reproducible match on the same input. A challenge alone cannot establish that an answer is wrong.

## Three Work Modes

Configure one 3-way switch (`workMode`) in the DSH plugin settings panel (takes effect on new sessions; use the plugin toggle to disable):

| Mode | `workMode` | Initial GIH Entry Tools | Intended Use |
|---|---|---|---|
| **Autonomous** | `autonomous` | **1** (`cap_discover`) | Zero-intrusion start; model answers directly or discovers/enables tools on demand |
| **Assisted (Recommended)** | `assisted` | **3** (`cap_discover`, `cap_inspect`, `org_manage`) | Best balance: inspect contracts/counterexamples and toggle tools anytime without clutter |
| **Guided** | `guided` | **9** (all GIH meta-tools + optional navigation) | Full GIH toolset upfront with optional, non-mandatory navigation |

- **Zero forced startup workflows**: `enableProactiveHints` defaults to `false`; hardcoded visual/domain keyword routers (`VISUAL_TASK_RE`, `buildDomainFirstSteps`) have been removed. Simple questions, translations, or explicit no-tool requests finish in 0 GIH tool calls.
- **Backward-compatible config precedence**: `off` > `workMode` > `bootstrapMode` > `minimalBootstrap` > default `full` (existing `3.0.x` configs continue working; legacy `dual` stays supported with a notice; explicit `false` flags act as ceilings).

## Core features

1. **Minimal Bootstrap Core & Native Settings UI**: Pure `resolveMode(config)` in `src/work-mode.js`, real DSH `Config` (`.volatile()`), and native client settings slot (`src/client.js`).
2. **Autonomous Tool Discovery & Progressive Learning**: Single authoritative contract per tool (`org_manage` `describe_action`, 12 built-in tools with valid examples, counterexamples, limits, and `outputSchema`), plus dynamic unknown runtime tool discovery, preflight (`cap_dry_run`), real execution, and contract-drift invalidation.
3. **Modular Human Organization Knowledge**: `org_knowledge_query({ id, view: "practice" })` extracts single-mechanism practice cards (`minimal_practice`, `failure_conditions`, `simplification`, `exit_conditions`, `single_agent_fallback`) across all **50 mechanisms** and **115 organization forms** (including Section 8 multi-agent relationship patterns and everyday Chinese queries), annotated with live host availability.
4. **Challengeable, Revisable, Forgettable Experience**: 4 base statuses (`unverified_hypothesis`, `verified`, `refuted`, `superseded`) + orthogonal applicability flags (`stale`, `evidence_missing`, `expired`), strict verification gate bound to real `traceIds` and `contract_hash`, `challenge_experience`, `refute_experience`, atomic `supersedesId`/`expectedRevision`, and zero-leak `forget_experience`.
5. **Multi-Agent Relationships & Real DSH Collaboration**: `src/organization-plan.js` (v2 schema separating cyclic multi-edge `relations[]` from acyclic `tasks[].dependsOn` with exact `cyclePath`) and `src/dsh-collaboration.js` (bounded `tools/result` + `subagent/start`/`subagent/end` observation, deliverable acceptance, goal-version superseding, and shared-identity disclosure without requiring prior `cap_discover`).

## Install

For Native mode in DSH 0.3.0-rc.5 or 0.4.0-rc.2 with pnpm, select the profile you use. The following example targets headless.

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.2.1
dsh --profile headless --dump-config
```

To remove the plugin, run `dsh plugin --profile headless remove @gih-dsh/bundle` in the same profile. Restore your previous settings before reinstalling an earlier version.

## Real-world A/B Showcase: Pelican on a Bicycle (v3.0.3 Historical Run)

In a single-run Windows Desktop comparison using `DeepSeek-V4.1-Flash Max` on the same single-file HTML/CSS/SVG prompt, the [GIH run](../examples/showcase/pelican-bicycle/with-gih.html) (`68.1 KB / 1,670 lines`) added **2-bone inverse-kinematics pedaling**, a **synthesized Web Audio double bell**, **container queries**, `prefers-reduced-motion`, and caught headline/tail overlap plus paused sub-animations — compared with the [baseline](../examples/showcase/pelican-bicycle/baseline.html) (`45.7 KB / 1,015 lines`, CSS breeze toggle only), at higher time/token cost (`17m07s / 64 steps / ¥1.558` vs `9m53s / 37 steps / ¥0.8706`). [Full comparison & notes →](../examples/showcase/pelican-bicycle/README.md)

## Scope and Verification

There are **12 optional local tools**, **200 tool references**, **115 organization forms**, **53 modular mechanisms**, and **40 anti-patterns**. A catalog match never grants access; `cap_dry_run` checks structure (`executed: false`) without executing computation; saving an organization plan spawns no agents.

Run `npm run build:client` once before `npm run verify` in a full Git clone with development dependencies installed: `src/client.js` stays readable ESM for Node tests, while DSH loads the generated CommonJS factory at `lib/client.js` (rebuilt automatically by `prepack` on `npm pack` / `npm publish`). See [release notes](RELEASE-3.2.1.md) for the test scope and [the roadmap](ROADMAP-3.3.md) for potential future work.

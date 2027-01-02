<div align="center">

<img src="../icon.svg" width="64" height="64" alt="GIH-DSH Logo" />

# GIH-DSH

**A lightweight runtime & coordination layer for DeepSeek Harness**

Keep judgment with the model. Leave conflict guards, subagent binding, and honest observability to the runtime.

[![npm](https://img.shields.io/npm/v/%40gih-dsh%2Fbundle?color=2563eb&label=npm)](https://www.npmjs.com/package/@gih-dsh/bundle)
[![Release](https://img.shields.io/github/v/release/julianbarthel6246-ux/dsh-gih-plugins?color=0ea5e9&label=release)](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/releases)
[![CI](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/julianbarthel6246-ux/dsh-gih-plugins/actions/workflows/ci.yml)
![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.5%20%7C%200.4.0--rc.2-10b981)
![Node](https://img.shields.io/badge/node-24%2B-339933)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b)](../LICENSE)

[Quick Install](#quick-install) · [How It Works](#how-it-works) · [Showcase](#ab-showcase-pelican-on-a-bicycle) · [简体中文](../README.md) · [Release 3.4.0](RELEASE-3.4.0.md)

</div>

---

## Why GIH-DSH?

Simple questions don't need orchestration—the model just answers. When work spans multiple files, unfamiliar tools, parallel subagents, and independent verification, prompts alone start to fray:

- **Concurrent subagents lose identity** when lifecycle events arrive out of order without parent call IDs.
- **Parallel edits collide silently** unless conflicts are caught at admission time before touching disk.
- **Long sessions drift** after compaction or repeat the same failing edit three times in a row.
- **Plugin ecosystems collide** when two plugins register the same tool name in one scope.

GIH-DSH stays out of the way when you don't need it, and steps into the native DSH execution pipeline when you do.

---

## How It Works

```mermaid
flowchart LR
  subgraph Model["Model Autonomy"]
    Direct["Direct Solve (0 GIH calls)"]
    Tools["On-Demand Tools (1 / 3 / 9 entries)"]
  end

  subgraph Runtime["DSH Native Runtime (v3.4)"]
    Gate["4-Stage Admission: pre-execute -> guard -> execute -> result"]
    ALS["AsyncLocalStorage Subagent Binding"]
    Signals["gih:runtime Bounded Hints (<=320B / max 2)"]
    Status["/gih-status Human Command"]
  end

  subgraph Peers["Peer Plugins"]
    Rename["Conflict-Safe Auto-Rename (gih_*)"]
    Contract["gih.peer.v1 Read-Only Metadata"]
  end

  Direct --> Gate
  Tools --> Gate
  Gate --> ALS
  Gate --> Signals
  Gate --> Status
  Peers -. "Preserves peer tools" .-> Rename
  Peers -. "No extra privileges" .-> Contract
```

Even if the model never mentions or calls GIH directly, `v3.4` stays active at the native layer:

1. **Exact native subagent binding** — Concurrent same-description siblings, out-of-order completions, and renamed tools (e.g. `delegate_probe`) correlate via single-use `AsyncLocalStorage` tickets. Unrelated external events count as `unknown` and never consume reserved tasks.
2. **Write-conflict & stale-artifact protection** — Opt into `protect` to serialize overlapping `write`, `edit`, and `apply_patch` (`Move to`) operations before disk mutation, enforce `reserve_batch` write leases, and flag deliverables modified after verification (`GIH_STALE_ARTIFACT`).
3. **Straightforward observability via `/gih-status`** — Inspect what actually happened without asking the model to recall from memory:

```text
GIH-DSH 3.4.0 (host: 0.4.0-rc.2, root: r_71ab851d, epoch: 1)
Mode: guided · balanced | runtimeIntegration: requested=protect effective=protect | memory=off
Coverage: write=operation, edit=operation, apply_patch=operation, subagent=in_process, shell=not_covered, remote=not_covered
What GIH did: orientation.prepared=true, interventions=1, linkedDispatch=2, linkedReservedTask=0, unknownRuns=1
What happened next: gihToolCalls=0, nativeRuns started=2/ended=2/accepted=0
Recent interventions:
  - #1 +12ms admission edit [a01] -> denied (GIH_WRITE_CONFLICT) [guard_denied]
Unknown / cannot determine causality: adapterSaw=unknown, adoption=unknown, billedExtraTokens=unknown, effectOnQuality=unknown
```

---

## A/B Showcase: Pelican on a Bicycle

Same Windows Desktop **DeepSeek Harness** session, same model (`DeepSeek-V4.1-Flash Max` · standard mode), same single-file HTML/CSS/SVG prompt, rendered in Edge at `1440×1000`:

| Baseline ([`baseline.html`](../examples/showcase/pelican-bicycle/baseline.html)) | With GIH ([`with-gih.html`](../examples/showcase/pelican-bicycle/with-gih.html)) |
| :---: | :---: |
| ![Baseline render](../examples/showcase/pelican-bicycle/baseline.png) | ![With GIH render](../examples/showcase/pelican-bicycle/with-gih.png) |

| Dimension | Baseline | With GIH |
| :--- | :--- | :--- |
| Motion & Audio | Static CSS legs + breeze toggle | **2-bone IK pedaling (`solveLeg`) + `rAF`**, **Web Audio double bell** |
| Self-Check Fixes | Switch label & wing seam | Fixed headline/tail overlap, paused sub-animations, verified desktop & mobile |
| Output Size | `45.7 KB` / `1,015` lines | **`68.1 KB` / `1,670` lines** (zero external deps, `cqw`, `prefers-reduced-motion`) |
| Time & Cost | `9m53s` · `37 steps` · `¥0.8706` | `17m07s` · `64 steps` · `¥1.558` |

[Inspect full comparison and offline HTML files →](../examples/showcase/pelican-bicycle/README.md)

---

## Quick Install

Supports **DeepSeek Harness `0.3.0-rc.5` (Cordis `4.2.1`) and `0.4.0-rc.2` (Cordis `4.3.0`)** in Native tool mode (Node.js `24+` and pnpm required).

```sh
dsh plugin --profile headless add @gih-dsh/bundle@3.4.0
dsh --profile headless --dump-config
```

Confirm `- id: gih-dsh` appears once, then start a new session.

**Rollback to `3.3.1`:**

```sh
dsh plugin --profile headless remove @gih-dsh/bundle
dsh plugin --profile headless add @gih-dsh/bundle@3.3.1
```

---

## Configuration

### Three Work Modes × Five Resource Preferences

| Mode (`workMode`) | Legacy Alias | Initial Tools | Best For |
| :--- | :--- | :---: | :--- |
| **`autonomous`** | `single` | `1` | Minimal footprint (`cap_discover` only); model opens tools on demand |
| **`assisted`** | `minimal` | `3` | `cap_discover`, `cap_inspect`, `org_manage` |
| **`guided` (Default & Recommended)** | `full` | `9` | Full toolkit upfront with non-mandatory navigation |

Five resource preferences: `economy` / `balanced` (default) / `time` / `quality` / `time_quality` (dual-select in either click order). Default `maxManagedConcurrent`: `10` (`0–16`).

### v3.4 Runtime Controls

| Setting | Values | Default | Behavior |
| :--- | :--- | :---: | :--- |
| `runtimeIntegration` | `off` / `observe` / `protect` | `observe` | `observe` logs coverage and advisory findings; `protect` enforces caps, write leases, and stale checks |
| `runtimeHints` | `auto` / `off` | `auto` | Injects bounded `gih:runtime` hints (`<=320B`, max 2/task, 6-step cooldown) on repeat failures, stale artifacts, or post-compaction |
| `projectMemory` | `off` / `project` | `off` | Opt-in persistence via DSH `storage.domain` (HMAC-SHA256 alias, 100 entries/30d, epoch-guarded clear/delete) |
| `localTrace` | `off` / `session` | `session` | Bounded 256-entry in-memory ring buffer read by `/gih-status` |
| `toolNaming` | `auto` / `prefixed` | `auto` | Auto-renames colliding entries to `gih_<name>` while keeping peer implementations intact |

`/gih-status` also supports `json`, `memory`, `forget-memory <id>`, and `clear-memory` (falls back to `/gih-runtime-status` on command collisions).

---

## What's Inside

| `12` | `200` | `12` | `115` | `53` | `40` | `10` |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Pure local tools | Capability refs | Method cards | Org forms | Modular mechanisms | Anti-patterns | Bundled skills (rank `600`) |

---

## Coverage Boundaries

| Channel | Status | Details |
| :--- | :---: | :--- |
| Local `write` / `edit` / `apply_patch` | **Covered** | Mutex, all-or-nothing multi-target locks, `reserve_batch` leases, and TOCTOU re-checks in `protect` mode |
| Local in-process `subagent` | **Covered** | `AsyncLocalStorage` dispatch binding (20-round interleaved stress test: 40/40 exact) and `gih:child-boundary` |
| `shell` / scripts / generators | `not_covered` | Arbitrary shell write targets are not statically intercepted; reported plainly in `/gih-status` |
| `remote` host files | `not_covered` | Fails closed (`GIH_COVERAGE_UNKNOWN`) in `protect` mode |

---

## Docs

[Release 3.4.0](RELEASE-3.4.0.md) · [Release 3.3.1](RELEASE-3.3.1.md) · [Changelog](../CHANGELOG.md) · [User Guide](USER_GUIDE.md) · [Migration Guide](V3.2_MIGRATION_GUIDE.md) · [Architecture](ARCHITECTURE.md) · [Security](SECURITY.md)

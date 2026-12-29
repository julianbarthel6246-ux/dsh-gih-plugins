# `dsh-plugin-gih-telemetry`

Independent DeepSeek Harness (`dsh 0.3.0-rc.4` / Cordis `4.2.1`) plugin providing 100% passive, zero-model-token A/B ablation and intervention telemetry.

## What It Does

- **Strictly Passive**: registers **0 model-facing tools**, makes **0 prompt edits**, and injects **0 model tokens**.
- Aggregates per-session metrics across `tools/result` and `session/event`:
  - `totalTurns`, `totalToolCalls`, `toolSuccessCount`, `toolErrorCount`, `toolTimeoutCount`, `toolAbortedCount`
  - `verifiedSkillReads` & `skillReadCount` (actual `skill` tool invocations, separating real usage from catalog exposure)
  - `pluginInterventions`, `interventionTurns`, and `healthyZeroOverheadRatio`
  - `servedModels` and disjoint `usage` (`inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `reasoningTokens`, `totalTokens`)
- Persists snapshots via uninstall-safe `appendPluginRecord(session, 'plugin:gih-telemetry/metrics', snapshot)` (`ignorable: true`), registers an optional pure CQRS projection (`gihTelemetry`) regardless of Cordis load order, seeds cumulative counters on resumed sessions, and supports an optional JSONL `exportPath` sink.
- **Paired A/B Comparison (`scripts/compare-ab-runs.mjs`)**: `gih-telemetry` records pure session telemetry (`sessionId`, `servedModels`, `usage`, `healthyZeroOverheadRatio`, `pluginInterventions`). Because an offline evaluator decides task success, your benchmark harness merges each task's `taskId` and `passed` (boolean) or `score` (numeric) into the exported JSONL rows before running `node scripts/compare-ab-runs.mjs --off off.jsonl --on on.jsonl`.

## Install

```bash
dsh plugin --profile headless add dsh-plugin-gih-telemetry
```

# `dsh-plugin-gih-telemetry`

Independent runtime plugin for **DeepSeek Harness (`dsh >=0.3.0-rc.4 <0.5.0`)** providing 100% passive, **zero-model-token** A/B ablation and intervention telemetry.

## Behavior

- **Strictly passive**: registers **0 model-facing tools**, makes **0 prompt edits**, and injects **0 model tokens**.
- **Metrics recorded per session**:
  - `totalTurns`, `totalToolCalls`, `toolSuccessCount`, `toolErrorCount`, `toolTimeoutCount`, `toolAbortedCount`
  - `verifiedSkillReads` & `skillReadCount` (actual `skill` tool invocations, distinguishing real usage from catalog exposure)
  - `pluginInterventions`, `interventionTurns`, and `healthyZeroOverheadRatio` (deduplicated by `UserMessage.id` across `tools/result` and `user/message`)
  - `servedModels` and disjoint token `usage` (`inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `reasoningTokens`, `totalTokens`)
- **Resumed sessions & arbitrary load order**: automatically seeds cumulative counters from prior `plugin:gih-telemetry/metrics` records on resumed sessions, and registers the pure CQRS `gihTelemetry` projection via nested `ctx.inject(['sessionProjections'], ...)` regardless of Cordis plugin load order.
- **Uninstall-safe persistence & JSONL export**: persists `plugin:gih-telemetry/metrics` (`ignorable: true`) and optionally appends per-turn / session-disposal rows to a local `exportPath` JSONL file.

## Configuration

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Master toggle for clean A/B ablation |
| `persistPluginRecords` | `boolean` | `true` | Append `plugin:gih-telemetry/metrics` (`ignorable: true`) at each turn end |
| `exportPath` | `string` | `undefined` | Optional local JSONL file path for offline run analysis |
| `armLabel` | `string` | `undefined` | Optional experiment arm label stamped into exported JSONL rows (e.g. `"all-on"`, `"all-off"`) |

## Paired A/B Comparison

`gih-telemetry` records objective runtime metrics (`sessionId`, `servedModels`, `usage`, `healthyZeroOverheadRatio`, `pluginInterventions`). Because an external evaluator grades task correctness, merge each task's `taskId` and `passed` (boolean) or `score` (number) into your exported JSONL rows before comparing arms:

```bash
node scripts/compare-ab-runs.mjs --off ./off.jsonl --on ./on.jsonl
```

## Install & Uninstall

```bash
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-telemetry
dsh plugin --profile headless remove dsh-plugin-gih-telemetry
```

## Limitations

- JSONL export is best-effort and swallows I/O errors so passive telemetry can never disrupt host execution.
- Task pass/fail grading is intentionally outside this plugin's scope.

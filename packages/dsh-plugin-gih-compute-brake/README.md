# `dsh-plugin-gih-compute-brake`

Independent runtime plugin for **DeepSeek Harness (`dsh >=0.3.0-rc.4 <0.5.0`)** that complements `@deepseek-ai/dsh-repeat-tool-reminder` with *non-identical* stagnation detection, external BATS budget caps, and `served_model` drift protection — with **0 token overhead on healthy turns**.

## Behavior

- **Healthy turns**: strictly **0 injected tokens**. Productive distinct-target alternation (such as `edit(a.ts) → bash(test a) → edit(b.ts) → bash(test b)`) never triggers stagnation.
- **Non-identical stagnation detection** (tracks top-level model-direct calls; nested PTC sub-calls are excluded):
  1. **Consecutive failure streaks** across varying tools or arguments (`maxConsecutiveFailures`).
  2. **Stagnant `A<->B` oscillation**: triggers only when alternating calls contain failures or repeat identical targets/arguments across the even window (`oscillationWindow`).
  3. **Same-file edit churn**: repeated edits (`write`, `edit`, `str_replace_editor`, `apply_patch` unified diffs) to the same file without an intervening passing read/test verification (`maxSameFileEditsWithoutReadOrTest`).
- **External BATS budget governor**: tracks per-agent `steps`, `toolCalls`, `totalTokens`, and `reasoningTokens`, emitting one terse factual line at `softBudgetRatio` and halting cleanly via `agent/pre-step` `{ kind: 'reject' }` + safe deferred inbox drain at any configured hard cap.
- **`served_model` drift guard**: optional `expectedModel` check that warns or halts if the backend silently switches models mid-session.
- **Human turn unblock**: a fresh human `user` message resets stagnation streaks and clears a stagnation hard-stop, while hard session budgets and model-drift halts remain latched.

## Configuration

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Master toggle for clean A/B ablation |
| `maxConsecutiveFailures` | `number` | `4` | Consecutive failing tool calls before soft stagnation notice (`0` disables) |
| `oscillationWindow` | `number` | `6` | Even window length (`>= 4`) for stagnant `A<->B` oscillation |
| `maxSameFileEditsWithoutReadOrTest` | `number` | `4` | Same-file edits without passing read/test verification (`0` disables) |
| `hardStagnationLimit` | `number` | `3` | Stagnation hits before hard stop (`0` disables hard stagnation stop) |
| `softBudgetRatio` | `number` | `0.8` | Fraction of any hard budget that emits one soft factual warning |
| `maxSteps` | `number` | `undefined` | Optional hard cap on assistant steps per session |
| `maxToolCalls` | `number` | `undefined` | Optional hard cap on model-direct tool calls per session |
| `maxTotalTokens` | `number` | `undefined` | Optional hard cap on cumulative total tokens per session |
| `maxReasoningTokens` | `number` | `undefined` | Optional hard cap on cumulative reasoning tokens per session |
| `expectedModel` | `string` | `undefined` | Optional pinned `served_model` identifier |
| `haltOnModelDrift` | `boolean` | `true` | Halt immediately on `expectedModel` mismatch (`false` emits one soft notice without skipping budget accounting) |
| `persistPluginRecords` | `boolean` | `true` | Record `plugin:gih-brake/event` (`ignorable: true`) in the session log |

## Install & Uninstall

```bash
dsh plugin --profile headless add /abs/path/to/dsh-gih-plugins/packages/dsh-plugin-gih-compute-brake
dsh plugin --profile headless remove dsh-plugin-gih-compute-brake
```

## Limitations

- Budget caps are opt-in (`undefined` by default) because open-ended engineering tasks vary widely in legitimate step/token length.
- Intentionally omits any pre-hoc dynamic model router (`arXiv:2610.02762`).

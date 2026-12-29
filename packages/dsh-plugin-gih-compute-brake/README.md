# `dsh-plugin-gih-compute-brake`

Independent DeepSeek Harness (`dsh 0.3.0-rc.4` / Cordis `4.2.1`) plugin complementing `@deepseek-ai/dsh-repeat-tool-reminder` with non-identical stagnation detection, external BATS budgets, and `served_model` drift protection.

## What It Does

- **Non-Identical Stagnation Detector**:
  1. Consecutive failing tool streaks across varying tools/arguments (`maxConsecutiveFailures`, default `4`).
  2. Alternating `A <-> B` oscillation loops (`oscillationWindow`, default `6`).
  3. Same-file edit churn without an intervening read/test pass (`maxSameFileEditsWithoutReadOrTest`, default `4`).
- **External BATS Budget Governor**: tracks per-agent `steps`, `toolCalls`, `totalTokens`, and `reasoningTokens` (with configurable `softBudgetRatio`, default `0.8`, and optional hard caps `maxSteps`, `maxToolCalls`, `maxTotalTokens`, `maxReasoningTokens`).
- **`served_model` Drift Guard**: optional `expectedModel` assertion that flags or halts silent backend model switches.
- **Zero Overhead on Healthy Turns**: injects 0 tokens below thresholds; emits 1 terse factual notice at soft thresholds; halts deterministically via `agent/pre-step` `{ kind: 'reject' }` + `agent.cancel({ kind: 'hook', reason })` at hard limits.

## Install

```bash
dsh plugin --profile headless add dsh-plugin-gih-compute-brake
```

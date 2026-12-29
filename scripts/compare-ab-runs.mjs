#!/usr/bin/env node
/**
 * Paired ON/OFF telemetry comparator for DeepSeek Harness A/B experiments.
 * Computes paired score deltas, token/reasoning multipliers, zero-overhead ratio,
 * served_model consistency checks, and GRADUATION / RETAIN / REGRESS verdicts.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Parse a JSONL file where each line describes one task run:
 * { taskId, passed?: boolean, score?: number, servedModels?: string[], usage?: { totalTokens, reasoningTokens }, healthyZeroOverheadRatio?: number, pluginInterventions?: number }
 */
export function readJsonl(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  return raw.split(/\r?\n/).map((line, i) => {
    try {
      return JSON.parse(line);
    } catch (err) {
      throw new Error(`Invalid JSON on line ${i + 1} of ${filePath}: ${err.message}`);
    }
  });
}

function numericScore(row) {
  if (typeof row.score === 'number' && Number.isFinite(row.score)) return row.score;
  if (typeof row.passed === 'boolean') return row.passed ? 1 : 0;
  return undefined;
}

function sanitizeTokenCount(val) {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : 0;
}

function totalTokensOf(row) {
  return sanitizeTokenCount(row.usage?.totalTokens ?? row.totalTokens);
}

function reasoningTokensOf(row) {
  return sanitizeTokenCount(row.usage?.reasoningTokens ?? row.reasoningTokens);
}

function rowKey(row, label, index) {
  const raw = row?.taskId ?? row?.sessionId;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error(`${label} row #${index + 1} is missing a non-empty string taskId or sessionId.`);
  }
  return raw.trim();
}

/**
 * Compare paired baseline (OFF) and treatment (ON) JSONL run arrays.
 */
export function comparePairedRuns(offRows, onRows, options = {}) {
  const minBaselineForGraduation = options.minBaselineForGraduation ?? 0.9;
  const maxCostMultiplierForRetain = options.maxCostMultiplierForRetain ?? 1.25;
  const minLiftForRetain = options.minLiftForRetain ?? 0.03;

  const offByTask = new Map();
  for (let i = 0; i < offRows.length; i++) {
    offByTask.set(rowKey(offRows[i], 'OFF', i), offRows[i]);
  }
  const onByTask = new Map();
  for (let i = 0; i < onRows.length; i++) {
    onByTask.set(rowKey(onRows[i], 'ON', i), onRows[i]);
  }

  const commonIds = [...offByTask.keys()].filter((id) => onByTask.has(id)).sort();
  if (commonIds.length === 0) {
    throw new Error('No overlapping taskId/sessionId pairs found between OFF and ON runs.');
  }

  let offScoreSum = 0;
  let onScoreSum = 0;
  let scoredPairs = 0;
  let fixed = 0;
  let broken = 0;
  let offTokensSum = 0;
  let onTokensSum = 0;
  let offReasoningSum = 0;
  let onReasoningSum = 0;
  let zeroOverheadSum = 0;
  let zeroOverheadCount = 0;
  let totalInterventions = 0;

  const offModels = new Set();
  const onModels = new Set();
  const modelMismatches = [];

  for (const id of commonIds) {
    const off = offByTask.get(id);
    const on = onByTask.get(id);

    const sOff = numericScore(off);
    const sOn = numericScore(on);
    if (sOff !== undefined && sOn !== undefined) {
      scoredPairs += 1;
      offScoreSum += sOff;
      onScoreSum += sOn;
      if (sOff < sOn) fixed += 1;
      if (sOff > sOn) broken += 1;
    }

    offTokensSum += totalTokensOf(off);
    onTokensSum += totalTokensOf(on);
    offReasoningSum += reasoningTokensOf(off);
    onReasoningSum += reasoningTokensOf(on);

    if (typeof on.healthyZeroOverheadRatio === 'number') {
      zeroOverheadSum += on.healthyZeroOverheadRatio;
      zeroOverheadCount += 1;
    }
    if (typeof on.pluginInterventions === 'number') {
      totalInterventions += on.pluginInterventions;
    }

    const mOff = (off.servedModels ?? (off.servedModel ? [off.servedModel] : [])).slice().sort();
    const mOn = (on.servedModels ?? (on.servedModel ? [on.servedModel] : [])).slice().sort();
    for (const m of mOff) offModels.add(m);
    for (const m of mOn) onModels.add(m);
    if (mOff.length > 0 && mOn.length > 0 && JSON.stringify(mOff) !== JSON.stringify(mOn)) {
      modelMismatches.push({ taskId: id, off: mOff, on: mOn });
    }
  }

  const offMean = scoredPairs > 0 ? offScoreSum / scoredPairs : null;
  const onMean = scoredPairs > 0 ? onScoreSum / scoredPairs : null;
  const delta = offMean !== null && onMean !== null ? Number((onMean - offMean).toFixed(4)) : null;
  const tokenMultiplier = offTokensSum > 0 ? Number((onTokensSum / offTokensSum).toFixed(4)) : null;
  const reasoningMultiplier = offReasoningSum > 0 ? Number((onReasoningSum / offReasoningSum).toFixed(4)) : null;
  const meanZeroOverheadRatio =
    zeroOverheadCount > 0 ? Number((zeroOverheadSum / zeroOverheadCount).toFixed(4)) : null;

  let verdict = 'INCONCLUSIVE';
  if (modelMismatches.length > 0) {
    verdict = 'INVALID_MODEL_DRIFT';
  } else if (delta !== null && offMean !== null) {
    if (delta < -0.01 || (delta <= 0 && tokenMultiplier !== null && tokenMultiplier > maxCostMultiplierForRetain)) {
      verdict = 'REGRESS';
    } else if (offMean >= minBaselineForGraduation && Math.abs(delta) < minLiftForRetain) {
      verdict = 'GRADUATION_CANDIDATE';
    } else if (delta >= minLiftForRetain && (tokenMultiplier === null || tokenMultiplier <= maxCostMultiplierForRetain)) {
      verdict = 'RETAIN';
    }
  }

  return {
    pairedCount: commonIds.length,
    scoredPairs,
    offMeanScore: offMean !== null ? Number(offMean.toFixed(4)) : null,
    onMeanScore: onMean !== null ? Number(onMean.toFixed(4)) : null,
    scoreDelta: delta,
    fixedCount: fixed,
    brokenCount: broken,
    tokenMultiplier,
    reasoningMultiplier,
    meanZeroOverheadRatio,
    totalInterventions,
    servedModelsOff: [...offModels].sort(),
    servedModelsOn: [...onModels].sort(),
    modelConsistencyOk: modelMismatches.length === 0,
    modelMismatches,
    verdict,
  };
}

function main() {
  const args = process.argv.slice(2);
  let offPath;
  let onPath;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--off') offPath = args[++i];
    else if (args[i] === '--on') onPath = args[++i];
  }
  if (!offPath || !onPath) {
    console.error('Usage: node scripts/compare-ab-runs.mjs --off <off.jsonl> --on <on.jsonl>');
    process.exit(2);
  }
  const report = comparePairedRuns(readJsonl(offPath), readJsonl(onPath));
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}

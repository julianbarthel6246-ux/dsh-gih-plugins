/**
 * @module dsh-plugin-gih-telemetry
 * Independent DeepSeek Harness plugin: 100% passive, zero-model-token A/B ablation
 * and intervention telemetry recorder. Registers zero tools and injects zero prompt tokens.
 * Persists uninstall-safe `plugin:gih-telemetry/metrics` records (`ignorable: true`) and
 * registers a pure CQRS `gihTelemetry` projection when `sessionProjections` is mounted.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { z as zod } from 'zod';
import type { Session, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-tools';
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import {
  SessionTelemetryAccumulator,
  emptyTelemetryMetrics,
  extractSkillName,
  type AdditionalContextRef,
  type GihTelemetryMetrics,
  type SessionTokenTotals,
} from './metrics.js';

export {
  SessionTelemetryAccumulator,
  emptyTelemetryMetrics,
  extractSkillName,
  type AdditionalContextRef,
  type GihTelemetryMetrics,
  type SessionTokenTotals,
};

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:gih-telemetry/metrics': GihTelemetryMetrics;
  }
}

/** Cordis plugin name. */
export const name = 'gih-telemetry';

/** Required Cordis services (sessionProjections and agents are resolved optionally via ctx.get). */
export const inject = ['tools', 'sessions'];

/** Plugin configuration. */
export interface Config {
  /** Master toggle for clean A/B ablation. Defaults to true. */
  enabled?: boolean;
  /** Persist uninstall-safe `plugin:gih-telemetry/metrics` records at each turn end. Defaults to true. */
  persistPluginRecords?: boolean;
  /** Optional local JSONL file path to append one metrics record per completed turn / session disposal. */
  exportPath?: string;
  /** Optional experiment arm label stamped into exported JSONL lines (e.g. "all-on", "all-off"). */
  armLabel?: string;
}

export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  persistPluginRecords: z.boolean().default(true),
  exportPath: z.string(),
  armLabel: z.string(),
});

const tokenTotalsSchema = zod.object({
  inputTokens: zod.number(),
  outputTokens: zod.number(),
  cacheReadTokens: zod.number(),
  cacheWriteTokens: zod.number(),
  reasoningTokens: zod.number(),
  totalTokens: zod.number(),
});

/** Zod schema for the `gihTelemetry` CQRS projection unit. */
export const gihTelemetryStateSchema = zod.object({
  sessionId: zod.string(),
  totalTurns: zod.number(),
  totalToolCalls: zod.number(),
  toolSuccessCount: zod.number(),
  toolErrorCount: zod.number(),
  toolTimeoutCount: zod.number(),
  toolAbortedCount: zod.number(),
  verifiedSkillReads: zod.array(zod.string()),
  skillReadCount: zod.number(),
  pluginInterventions: zod.number(),
  interventionTurns: zod.number(),
  servedModels: zod.array(zod.string()),
  usage: tokenTotalsSchema,
  healthyZeroOverheadRatio: zod.number(),
});

/** Minimal structural contract for optional `ctx.sessionProjections` registration. */
interface OptionalProjectionRegistry {
  register(unit: {
    key: string;
    stateVersion: number;
    stateSchema: unknown;
    init(header: SessionHeader): GihTelemetryMetrics;
    apply(state: GihTelemetryMetrics, event: SessionEvent): GihTelemetryMetrics;
  }): Promise<{ dispose(): Promise<void> }>;
}

/**
 * Pure synchronous CQRS projection fold over committed `plugin:gih-telemetry/metrics` records.
 * Returns the exact same state reference on unrelated events for zero overhead (`Object.is`).
 */
export function foldGihTelemetryEvent(
  state: GihTelemetryMetrics,
  event: SessionEvent,
): GihTelemetryMetrics {
  const record = pluginRecordOf(event);
  if (!record || record.type !== 'plugin:gih-telemetry/metrics') return state;
  const parsed = gihTelemetryStateSchema.safeParse(record.data);
  if (!parsed.success) return state;
  return parsed.data;
}

function appendJsonlSafe(
  exportPath: string | undefined,
  armLabel: string | undefined,
  snapshot: GihTelemetryMetrics,
  eventKind: 'turn_end' | 'session_disposed',
): void {
  if (!exportPath) return;
  try {
    fs.mkdirSync(path.dirname(exportPath), { recursive: true });
    const row = {
      ts: new Date().toISOString(),
      event: eventKind,
      ...(armLabel ? { arm: armLabel } : {}),
      ...snapshot,
    };
    fs.appendFileSync(exportPath, `${JSON.stringify(row)}\n`, 'utf8');
  } catch {
    // Passive telemetry must never interrupt host execution.
  }
}

/** Extract the latest valid `plugin:gih-telemetry/metrics` snapshot from a prefix of session events. */
function latestPersistedMetrics(events: readonly SessionEvent[]): GihTelemetryMetrics | undefined {
  let latest: GihTelemetryMetrics | undefined;
  for (const ev of events) {
    const rec = pluginRecordOf(ev);
    if (!rec || rec.type !== 'plugin:gih-telemetry/metrics') continue;
    const parsed = gihTelemetryStateSchema.safeParse(rec.data);
    if (parsed.success) latest = parsed.data;
  }
  return latest;
}

/**
 * Mount the 100% passive, zero-model-token A/B ablation telemetry recorder.
 */
export function apply(ctx: Context, rawConfig: Config = {}): void {
  if (rawConfig.enabled === false) return;

  const persistPluginRecords = rawConfig.persistPluginRecords ?? true;
  const exportPath = rawConfig.exportPath;
  const armLabel = rawConfig.armLabel;

  const accumulators = new WeakMap<Session, SessionTelemetryAccumulator>();
  const seedPromises = new WeakMap<Session, Promise<void>>();

  function ensureSeeded(session: Session, acc: SessionTelemetryAccumulator): Promise<void> | undefined {
    if (session.firstLiveSeq <= 0) return undefined;
    let pending = seedPromises.get(session);
    if (!pending) {
      pending = (async () => {
        try {
          const priorEvents = await session.readEvents(undefined, session.firstLiveSeq);
          const lastMetrics = latestPersistedMetrics(priorEvents);
          if (lastMetrics) {
            acc.seedPriorSnapshot(lastMetrics);
          }
        } catch {
          // Passive telemetry must never fail session resume.
        }
      })();
      seedPromises.set(session, pending);
    }
    return pending;
  }

  function accFor(session: Session): SessionTelemetryAccumulator {
    let acc = accumulators.get(session);
    if (!acc) {
      acc = new SessionTelemetryAccumulator(session.id);
      accumulators.set(session, acc);
      void ensureSeeded(session, acc);
    }
    return acc;
  }

  // Optional CQRS projection registration via nested ctx.inject so arbitrary Cordis plugin load order works cleanly
  ctx.inject(['sessionProjections'], (subCtx) => {
    const projections = subCtx.get('sessionProjections') as OptionalProjectionRegistry | undefined;
    if (!projections) return;
    let handlePromise: Promise<{ dispose(): Promise<void> }> | undefined;
    let disposed = false;

    handlePromise = projections
      .register({
        key: 'gihTelemetry',
        stateVersion: 1,
        stateSchema: gihTelemetryStateSchema,
        init: (header) => emptyTelemetryMetrics(header.id),
        apply: foldGihTelemetryEvent,
      })
      .then(async (handle) => {
        if (disposed) {
          await handle.dispose();
        }
        return handle;
      })
      .catch((error) => {
        subCtx.logger.warn('gih-telemetry: failed to register gihTelemetry projection: %o', error);
        return { dispose: async () => {} };
      });

    subCtx.effect(() => () => {
      disposed = true;
      if (handlePromise) {
        return handlePromise
          .then((handle) => handle.dispose())
          .catch(() => {
            // Ignore projection teardown errors.
          });
      }
      return undefined;
    }, 'gih-telemetry projection lifecycle');
  });

  ctx.effect(function* () {
    // 0. Eagerly seed resumed sessions from prior plugin:gih-telemetry/metrics records
    yield ctx.on('session/created', (session) => {
      try {
        if (session.firstLiveSeq > 0) {
          accFor(session);
        }
      } catch {
        // Ignore passive seeding errors.
      }
    });

    // 1. Passive tool-result observer (0 tokens, 0 modifications)
    yield ctx.on('tools/result', (exec, result) => {
      try {
        const session = exec.agent?.session;
        if (!session) return;
        const acc = accFor(session);
        const contextRefs: AdditionalContextRef[] | undefined = result.additionalContexts?.map((m) => ({
          id: m.id,
          sourceKind: m.source.kind,
        }));
        acc.onToolResult(
          exec.name,
          exec.arguments,
          result.isError,
          result.isError ? result.error.info?.code : undefined,
          contextRefs,
        );
      } catch (error) {
        ctx.logger.warn('gih-telemetry: tools/result observer error: %o', error);
      }
    });

    // 2. Passive session-event observer (tracks turns, model usage, skill/intervention events)
    yield ctx.on('session/event', (session, event) => {
      try {
        const acc = accFor(session);
        const pluginRec = pluginRecordOf(event);
        if (pluginRec) {
          if (pluginRec.type === 'plugin:gih-brake/event') {
            const data = pluginRec.data as { severity?: string } | null;
            if (data?.severity === 'hard') acc.onHardBrakeRecord();
          }
          return;
        }

        switch (event.type) {
          case 'turn/start':
            acc.onTurnStart();
            return;
          case 'user/message':
            acc.onUserMessageSourceKind(event.data.source.kind, event.data.id);
            return;
          case 'assistant/message':
            acc.onAssistantMessage(event.data.message.source.model, event.data.usage);
            return;
          case 'turn/end': {
            const pendingSeed = seedPromises.get(session);
            const finalizeTurn = () => {
              const snap = acc.onTurnEnd();
              if (persistPluginRecords) {
                // Defer outside session/event publication boundary to avoid reentrant Session.append rejection
                queueMicrotask(() => {
                  try {
                    appendPluginRecord(session, 'plugin:gih-telemetry/metrics', snap);
                  } catch {
                    // Ignore if session cannot accept appends at this boundary.
                  }
                });
              }
              appendJsonlSafe(exportPath, armLabel, snap, 'turn_end');
            };
            if (pendingSeed) {
              void pendingSeed.then(finalizeTurn);
            } else {
              finalizeTurn();
            }
            return;
          }
          default:
            return;
        }
      } catch (error) {
        ctx.logger.warn('gih-telemetry: session/event observer error: %o', error);
      }
    });

    // 3. Emit final summary on session disposal
    yield ctx.on('session/disposed', (session) => {
      try {
        const acc = accumulators.get(session);
        if (!acc) return;
        const snap = acc.snapshot();
        appendJsonlSafe(exportPath, armLabel, snap, 'session_disposed');
        accumulators.delete(session);
      } catch {
        // Ignore cleanup errors.
      }
    });
  }, 'gih-telemetry lifecycle');
}

export default { name, inject, Config, apply };

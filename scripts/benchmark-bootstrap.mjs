#!/usr/bin/env node
/**
 * GIH-DSH v3.2 Bootstrap, Reminder Overhead & Large-Catalog Scaling Benchmark.
 * Reports startup tool count, schema bytes, added_schema_bytes (vs off),
 * reminder_count, reminder_bytes, total_initial_bytes, lazy vs eager init,
 * and 100/500/1000-item catalog search latency.
 */

import { createStandaloneHost, createGihRuntime } from '../src/index.js';
import { CapabilityRegistry } from '../src/capability-registry.js';
import { CapabilityAwareness } from '../src/capability-awareness.js';
import { resolveMode, WORK_MODE_COPY } from '../src/work-mode.js';

const MODES = [
  { name: 'off', config: { bootstrapMode: 'off' }, tools: [] },
  { name: 'autonomous (1-entry)', config: { workMode: 'autonomous' }, tools: ['cap_discover'] },
  { name: 'dual (legacy 2-entry)', config: { bootstrapMode: 'dual' }, tools: ['cap_discover', 'org_manage'] },
  { name: 'assisted (3-entry)', config: { workMode: 'assisted' }, tools: ['cap_discover', 'cap_inspect', 'org_manage'] },
  { name: 'guided (9-entry)', config: { workMode: 'guided' }, tools: null },
];

function measureBootstrap(lazyBootstrap) {
  const t0 = performance.now();
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx, { lazyBootstrap });
  const bootMs = Number((performance.now() - t0).toFixed(2));

  const allMeta = rt.mountedMetaTools.map((n) => rt.adapter.dynamicTools.get(n));
  const rows = MODES.map((m) => {
    const resolved = resolveMode(m.config);
    const selected = m.tools === null ? allMeta : allMeta.filter((t) => m.tools.includes(t.name));
    const schemaJson = JSON.stringify(
      selected.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }))
    );
    const schemaBytes = selected.length === 0 ? 0 : Buffer.byteLength(schemaJson, 'utf8');
    const reminderText = resolved.promptPolicy?.injectStartupNote && resolved.promptPolicy?.startupNote ? String(resolved.promptPolicy.startupNote) : '';
    const reminderCount = reminderText ? 1 : 0;
    const reminderBytes = Buffer.byteLength(reminderText, 'utf8');
    return {
      mode: m.name,
      lazy: lazyBootstrap,
      toolCount: selected.length,
      schemaBytes,
      added_schema_bytes: schemaBytes,
      reminder_count: reminderCount,
      reminder_bytes: reminderBytes,
      total_initial_bytes: schemaBytes + reminderBytes,
      schemaChars: schemaJson.length,
    };
  });

  const q0 = performance.now();
  rt.awareness.discover({ query: '统计', installedOnly: false, limit: 5 });
  const firstQueryMs = Number((performance.now() - q0).toFixed(2));

  rt.dispose();
  return { bootMs, firstQueryMs, rows };
}

function measureCatalogScale(count) {
  const reg = new CapabilityRegistry();
  const t0 = performance.now();
  for (let i = 0; i < count; i++) {
    reg.register({
      id: `bench.cap.${i}`,
      name: `bench_cap_${i}`,
      domain: i % 2 === 0 ? '数据科学' : '软件工程',
      kind: 'mcp-server',
      purpose: `Benchmark capability #${i} for graph analytics, SQL query, and schema validation`,
      state: { installed: i % 10 === 0, enabled: true, visible: false, authorized: true },
    });
  }
  const registerMs = Number((performance.now() - t0).toFixed(2));
  const aw = new CapabilityAwareness(reg);
  const s0 = performance.now();
  for (let q = 0; q < 20; q++) {
    aw.discover({ query: 'graph analytics SQL schema', limit: 5 });
  }
  const avgSearchMs = Number(((performance.now() - s0) / 20).toFixed(3));
  return { count, registerMs, avgSearchMs };
}

const eager = measureBootstrap(false);
const lazy = measureBootstrap(true);
const scaling = [100, 500, 1000].map(measureCatalogScale);

console.log('=== SDK projection only. One timing per strategy. Use test:headless for DSH modes. ===');
console.log(`Eager boot: ${eager.bootMs}ms (first query: ${eager.firstQueryMs}ms)`);
console.log(`Lazy  boot: ${lazy.bootMs}ms (first query: ${lazy.firstQueryMs}ms)\n`);
console.table(
  lazy.rows.map(
    ({ mode, toolCount, added_schema_bytes, reminder_count, reminder_bytes, total_initial_bytes, schemaChars }) => ({
      mode,
      startup_tools: toolCount,
      added_schema_bytes,
      reminder_count,
      reminder_bytes,
      total_initial_bytes,
      schema_utf16_units: schemaChars,
    })
  )
);

console.log('\n=== Large-Catalog Scaling Benchmark ===');
console.table(scaling);

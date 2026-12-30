/**
 * Demo 01: Direct Solving vs. Progressive Capability Discovery (L0 -> L1/L2 -> L3/L4)
 * Demonstrates that GIH-DSH does not force multi-agent ceremony on simple tasks,
 * while giving the model rich progressive awareness when exploring unfamiliar domains.
 */

import assert from 'node:assert/strict';
import { createStandaloneHost, createGihRuntime } from '../src/index.js';

const ctx = createStandaloneHost();
const runtime = createGihRuntime(ctx, { guardMode: 'exploratory' });

try {
  // Step 1: Simulate first DSH pre-step (injects concise L0 capability map)
  const step1 = await ctx.emitPreStep({
    messages: [{ role: 'user', content: '分析 GitHub 仓库的近期 PR 并查询本地 DuckDB 数据' }],
    userText: '分析 GitHub 仓库的近期 PR 并查询本地 DuckDB 数据',
  });

  console.log('=== [Demo 01] L0 Overview Injected ===');
  console.log(step1.messages[0].content);

  // Step 2: Check organization knowledge on when NOT to over-organize
  const antiOver = await ctx.tools.execute('org_knowledge_query', {
    query: '何时不组织 直接解决 反过度工程',
    limit: 2,
  });
  assert.ok(antiOver.entries.length > 0, 'Expected anti-overengineering knowledge entries');
  console.log('\n=== Knowledge Reference (Anti-Overengineering) ===');
  for (const entry of antiOver.entries) {
    console.log(`- [${entry.disciplines.join('/')}] ${entry.title} (${entry.id})`);
  }

  // Step 3: Progressive capability discovery (L1/L2) across 16 domains
  const discovered = await ctx.tools.execute('cap_discover', {
    query: 'duckdb sql database github',
    limit: 4,
  });
  assert.ok(discovered.capabilities.length > 0, 'Expected non-empty capability discovery');
  console.log('\n=== L1/L2 Capability Discovery ===');
  for (const item of discovered.capabilities) {
    console.log(`- ${item.id} [${item.domain}] (${item.kind}) installed=${item.state.installed}`);
  }

  // Step 4: Inspect L3 full contract + learning packet for top match
  const topId = discovered.capabilities[0].id;
  const packet = await ctx.tools.execute('cap_inspect', { id: topId, depth: 'learning' });
  assert.equal(packet.found, true, `Expected learning packet for ${topId}`);
  console.log(`\n=== L3-L5 Learning Packet (${topId}) ===`);
  console.log({
    level: packet.level,
    source: packet.capability.authoritative_contract.source,
    install_hint: packet.capability.authoritative_contract.install_hint,
    guidance: packet.guidance,
  });

  // Step 5: L4 dry-run honesty check (cataloged but uninstalled -> refuses to fabricate success)
  const dry = await ctx.tools.execute('cap_dry_run', { id: topId, args: {} });
  console.log('\n=== L4 Dry-Run Honesty Check ===');
  console.log({ ok: dry.ok, stage: dry.stage, error: dry.error });

  // Step 6: Activate a capability (explicit next-step ToolStep freeze semantics)
  const activated = await ctx.tools.execute('org_manage', {
    action: 'activate_tools',
    params: { ids: [topId] },
  });
  assert.equal(activated.ok, false);
  assert.deepEqual(activated.activated, []);
  assert.equal(activated.skipped[0].reason, 'not_installed');
  console.log('\n=== Tool Activation (Next-Step Effective) ===');
  console.log({ activated: activated.activated, effectiveOnStep: activated.effectiveOnStep, note: activated.note });
} finally {
  runtime.dispose();
}

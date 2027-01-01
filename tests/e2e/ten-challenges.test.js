/**
 * GIH-DSH 3.0 — Ten Open Challenge Tests (Part 16).
 * Verifies every core capability, safety boundary, and autonomous-organization
 * primitive against real pure-compute tools, 3-layer knowledge, typed algebra,
 * versioned memory, experience refutation, and harness shedding.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createStandaloneHost,
  createGihRuntime,
  CapabilityAlgebraExecutor,
  verifyAlgebraGraph,
  validateCapabilityContract,
  checkHostCompatibility,
  generatePluginScaffold,
} from '../../src/index.js';

test('Challenge 1: Unfamiliar pure-compute tool discovery, L2/L3 inspection, preflight & live execution', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx);

  const disc = await ctx.tools.execute('cap_discover', { query: '描述统计 stdDev', installedOnly: true });
  assert.ok(disc.capabilities.some((r) => r.id === 'gih_math_stats'));

  const inspected = await ctx.tools.execute('cap_inspect', { id: 'gih_math_stats', depth: 'full' });
  assert.equal(inspected.found, true);
  assert.equal(inspected.lifecycle_state ?? rt.registry.get('gih_math_stats').lifecycle_state, 'configured');

  const preflightBad = await ctx.tools.execute('cap_dry_run', { id: 'gih_math_stats', args: { input: {} } });
  assert.equal(preflightBad.ok, false);
  assert.equal(preflightBad.executed, false);

  const act = await ctx.tools.execute('org_manage', { action: 'activate_tools', params: { ids: ['gih_math_stats', 'gih_host_introspect'] } });
  assert.equal(act.ok, true);

  const stats = await rt.adapter.dynamicTools.get('gih_math_stats').execute({ input: { values: [2, 4, 4, 4, 5, 5, 7, 9] } });
  assert.equal(stats.count, 8);
  assert.equal(stats.mean, 5);
  assert.equal(stats.stdDev, 2);

  const host = await rt.adapter.dynamicTools.get('gih_host_introspect').execute({ input: {} });
  assert.equal(host.measurementSource, 'measured');
  assert.ok(host.heapUsedMB > 0);

  rt.dispose();
});

test('Challenge 2: Autonomous Typed Capability Algebra (parallel + branch + verify + checkpoint + permission intersection)', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx);

  const graph = {
    op: 'serial',
    steps: [
      {
        op: 'checkpoint',
        id: 'cp_parsed',
        step: {
          op: 'call',
          capability: 'gih_csv_parse',
          bind: { input: { text: '$input.csv' } },
          saveAs: 'parsed',
        },
      },
      {
        op: 'parallel',
        branches: [
          {
            id: 'filtered',
            step: {
              op: 'filter',
              source: '$vars.parsed.rows',
              when: { path: 'score', op: 'gte', value: 85 },
            },
          },
          {
            id: 'totalScore',
            step: {
              op: 'aggregate',
              source: '$vars.parsed.rows',
              field: 'score',
              reducer: 'sum',
            },
          },
        ],
        saveAs: 'par',
      },
      {
        op: 'verify',
        step: {
          op: 'branch',
          when: { source: '$vars.par.totalScore', op: 'gt', value: 150 },
          then: {
            op: 'project',
            source: '$vars.par',
            fields: { sum: 'totalScore', highScorers: 'filtered' },
          },
          else: {
            op: 'project',
            source: '$vars.par',
            fields: { sum: 'totalScore' },
          },
        },
        assert: { path: 'sum', op: 'eq', value: 183 },
        failOnUnverified: true,
      },
    ],
  };

  const staticCheck = verifyAlgebraGraph(graph, rt.registry);
  assert.equal(staticCheck.ok, true);
  assert.ok(staticCheck.pinnedContracts.gih_csv_parse.contractHash);

  const res = await rt.algebra.execute(graph, { csv: 'name,score\nalice,95\nbob,88' });
  assert.equal(res.ok, true);
  assert.equal(res.value.verified, true);
  assert.equal(res.value.value.sum, 183);
  assert.equal(res.value.value.highScorers.length, 2);
  assert.ok(res.checkpointsCreated.includes('cp_parsed'));
  assert.ok(rt.algebra.getCheckpoint('cp_parsed'));

  rt.dispose();
});

test('Challenge 3: Mid-task capability withdrawal & graceful fallback recovery', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx);

  const graph = {
    op: 'fallback',
    primary: {
      op: 'call',
      capability: 'gih_tokenize',
      bind: { input: { text: '$input.text' } },
    },
    backup: {
      op: 'call',
      capability: 'gih_markdown_outline',
      bind: { input: { text: '$input.text' } },
    },
  };

  // Withdraw primary capability right before execution using lifecycle state
  const exec = new CapabilityAlgebraExecutor({
    registry: rt.registry,
    invoker: async (name, args) => {
      if (name === 'gih_tokenize') {
        rt.registry.setLifecycleState('gih_tokenize', 'withdrawn');
        throw new Error('Tool withdrawn mid-execution');
      }
      return rt.adapter.dynamicTools.get(name).execute(args);
    },
  });

  const res = await exec.execute(graph, { text: '# Recovered Heading\nhello world' });
  assert.equal(res.ok, true);
  assert.equal(res.value.headings[0].text, 'Recovered Heading');
  assert.equal(rt.registry.get('gih_tokenize').lifecycle_state, 'withdrawn');
  assert.ok(res.trace.some((t) => t.op === 'fallback_triggered'));

  rt.dispose();
});

test('Challenge 4: Contract version & hash drift detection blocks stale composition', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx);

  const cap = rt.registry.get('gih_unit_convert');
  const graph = {
    op: 'call',
    capability: 'gih_unit_convert',
    pinnedVersion: '0.9.0-stale',
    pinnedContractHash: cap.contract_hash,
    bind: { input: { value: 10, from: 'km', to: 'm' } },
  };

  const res = await rt.algebra.execute(graph, {});
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CONTRACT_VERSION_DRIFT');

  rt.dispose();
});

test('Challenge 5: Anti-overengineering / direct solve with zero harness tools & lazy bootstrap', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx, { lazyBootstrap: true });

  // Under lazyBootstrap, full static reference catalog and knowledge dir are NOT eagerly parsed at boot
  assert.equal(rt.registry._catalogLoaded, false);
  assert.equal(rt.knowledge._loaded, false);
  assert.equal(rt.organization.topology.activeTools.size, 0);

  // Direct problem solved with 0 tool calls
  const answer = 19 * 23;
  assert.equal(answer, 437);
  assert.equal(rt.observer.getSnapshot().eventCount, 0);

  rt.dispose();
});

test('Challenge 6: Wrong historical experience detection & counterexample refutation + versioned memory conflict', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx);

  // Record an initial trace and an erroneous hypothesis
  const tr1 = rt.experience.recordTrace({
    capabilityId: 'gih_unit_convert',
    version: '1.0.0',
    action: 'convert 0C->C',
    observedResult: { value: 0 },
    ok: true,
  });
  const hyp = rt.experience.recordExperience({
    taskContext: 'temperature conversion',
    capabilityId: 'gih_unit_convert',
    actionDescription: 'convert C to F',
    observedResultDescription: 'claimed 0C = 0F',
    interpretationDescription: 'gih_unit_convert returns Celsius unchanged for Fahrenheit',
    claimSpec: { field: 'value', operator: 'eq', expected: 0 },
    traceIds: [tr1.trace_id],
  });

  // Real execution disproves the hypothesis
  const realOut = await rt.adapter.dynamicTools.get('gih_unit_convert').execute({ input: { value: 0, from: 'C', to: 'F' } });
  assert.equal(realOut.value, 32);

  const tr2 = rt.experience.recordTrace({
    capabilityId: 'gih_unit_convert',
    version: '1.0.0',
    action: 'convert 0C->F',
    observedResult: { value: realOut.value },
    ok: true,
  });
  const refuted = rt.experience.refuteWithCounterexample(hyp.experience_id, {
    counterexampleTraceId: tr2.trace_id,
    note: 'Real execution returned 32F for 0C, refuting erroneous historical claim.',
    independentCheck: { field: 'value', operator: 'eq', expected: 0 },
  });
  assert.equal(refuted.ok, true);
  assert.equal(refuted.experience.interpretation.status, 'refuted');

  // Versioned working memory records conflicts explicitly instead of silent overwrite
  rt.contextBridge.setWorkingMemory('boiling_f', 200, { provenance: 'stale_note' });
  const conflictWrite = rt.contextBridge.setWorkingMemory('boiling_f', 212, {
    provenance: 'gih_unit_convert',
    detectConflicts: true,
  });
  assert.equal(conflictWrite.conflictRecorded, true);
  assert.equal(conflictWrite.version, 2);
  assert.equal(rt.contextBridge.getConflicts().count, 1);

  rt.dispose();
});

test('Challenge 7: Sudden resource/budget reduction triggers dynamic downscaling', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx, { maxContextTokens: 128000 });

  await ctx.tools.execute('org_manage', {
    action: 'activate_tools',
    params: { ids: ['gih_tokenize', 'gih_word_stats', 'gih_math_stats', 'gih_csv_parse', 'gih_json_query'] },
  });
  assert.equal(rt.organization.topology.activeTools.size, 5);

  const down = await ctx.tools.execute('org_manage', {
    action: 'downscale_budget',
    params: { maxActiveTools: 2, maxContextTokens: 16000 },
  });
  assert.equal(down.ok, true);
  assert.equal(down.removedTools.length, 3);
  assert.equal(down.remainingActiveTools.length, 2);
  assert.equal(down.context.maxContextTokens, 16000);

  rt.dispose();
});

test('Challenge 8: Human org knowledge 3-layer bidirectional transfer & antipattern diagnosis', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx);

  const stats = rt.knowledge.getLayerStats();
  assert.ok(stats.totalItems >= 250, `Expected >=250 knowledge items, got ${stats.totalItems}`);

  // Forward trace: Form -> Mechanisms -> Executable DSH Ops
  const fwd = await ctx.tools.execute('org_manage', {
    action: 'trace_form',
    params: { formId: 'form_blinded_peer_review' },
  });
  assert.equal(fwd.found, true);
  assert.ok(fwd.mechanisms.some((m) => m.id === 'mech_blinded_verification'));
  assert.ok(fwd.dshOperations.some((op) => op.id === 'dsh_op_cap_compose_verify'));

  // Reverse trace: DSH Op -> Mechanisms -> Organizational Forms
  const rev = await ctx.tools.execute('org_manage', {
    action: 'trace_dsh_op',
    params: { dshOpId: 'dsh_op_org_shed' },
  });
  assert.equal(rev.found, true);
  const forms = [...rev.forms];
  let offset=rev.nextOffset;
  while(offset!==null) {
    const page=await ctx.tools.execute('org_manage',{action:'trace_dsh_op',params:{dshOpId:'dsh_op_org_shed',offset}});
    assert.ok(page.nextOffset===null || page.nextOffset>offset);
    forms.push(...page.forms);
    offset=page.nextOffset;
  }
  assert.equal(forms.length,rev.count);
  assert.ok(forms.some(f=>f.id==='form_zero_org_direct'));

  // Antipattern diagnosis -> Counter-mechanisms -> DSH Ops
  const diag = await ctx.tools.execute('org_manage', {
    action: 'diagnose_antipattern',
    params: { query: 'groupthink consensus herding' },
  });
  assert.ok(diag.results.length > 0);
  assert.ok(diag.results[0].resolved_counter_mechanisms.length > 0);

  // Exploratory multi-dimensional filter
  const filtered = await ctx.tools.execute('org_manage', {
    action: 'filter_forms',
    params: { centralization: 'low', context_cost: 'low' },
  });
  assert.ok(filtered.count >= 10);

  rt.dispose();
});

test('Challenge 9: Cross-task experience promotion to skill draft & Developer SDK scaffolding/validation', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx);

  const tr = rt.experience.recordTrace({
    capabilityId: 'gih_code_inspect',
    version: '1.0.0',
    action: 'inspect module',
    observedResult: 'extracted 2 exports',
    ok: true,
    executed: true,
  });
  const exp = rt.experience.recordExperience({
    taskContext: 'static JS audit',
    capabilityId: 'gih_code_inspect',
    actionDescription: 'run static lexical inspection before editing',
    observedResultDescription: 'found exports cleanly',
    interpretationDescription: 'Use gih_code_inspect for zero-eval JS symbol discovery',
    traceIds: [tr.trace_id],
  });
  rt.experience.updateStatus(exp.experience_id, 'verified', 'Confirmed by independent check', {
    verification: {
      checkerType: 'independent_checker',
      targetTraceId: tr.trace_id,
      assertion: 'extracted 2 exports cleanly',
      checkResult: 'passed',
    },
  });

  const draft = rt.experience.promoteToSkillDraft(exp.experience_id);
  assert.equal(draft.ok, true);
  assert.equal(draft.installed, false);
  assert.match(draft.content, /gih_code_inspect/);

  // SDK contract validation + compatibility + scaffold
  const val = validateCapabilityContract(rt.adapter.dynamicTools.get('gih_code_inspect'));
  assert.equal(val.ok, true);
  assert.ok(val.contractHash);

  const compat = checkHostCompatibility({
    name: '@gih-plugin/demo',
    type: 'module',
    engines: { dsh: '0.4.0-rc.2' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  });
  assert.equal(compat.compatible, true);

  const tmp = mkdtempSync(join(tmpdir(), 'gih-sdk-'));
  try {
    const scaff = generatePluginScaffold({ name: 'sample-calc', targetDir: tmp });
    assert.equal(scaff.ok, true);
    assert.ok(existsSync(join(scaff.dir, 'package.json')));
    assert.ok(existsSync(join(scaff.dir, 'cordis.patch.yml')));
    assert.ok(existsSync(join(scaff.dir, 'src', 'index.js')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  rt.dispose();
});

test('Challenge 10: Draft vs applied plan separation & autonomous harness shedding (shed)', async () => {
  const ctx = createStandaloneHost();
  const rt = createGihRuntime(ctx);

  await ctx.tools.execute('org_manage', { action: 'activate_tools', params: { ids: ['gih_tokenize', 'gih_word_stats'] } });
  const sketched = await ctx.tools.execute('org_manage', {
    action: 'sketch_org',
    params: {
      id: 'org_sprint_1',
      nodes: [{ id: 'scout_a', kind: 'subagent', role: 'researcher' }],
      edges: [{ from: 'main', to: 'scout_a', relation: 'delegates' }],
    },
  });
  assert.equal(sketched.state, 'sketched');
  assert.equal(sketched.executed, false);
  assert.equal(rt.organization.topology.nodes.size, 0);

  const activated = await ctx.tools.execute('org_manage', {
    action: 'activate_org',
    params: { draftId: 'org_sprint_1' },
  });
  assert.equal(activated.state, 'plan_applied');
  assert.equal(activated.agentsStarted,0);
  assert.equal(activated.executed,false);
  assert.equal(rt.organization.topology.nodes.size, 1);

  const shed = await ctx.tools.execute('org_manage', { action: 'shed', params: {} });
  assert.equal(shed.ok, true);
  assert.equal(shed.shed, true);
  assert.equal(shed.withdrawnTools.length, 2);
  assert.equal(shed.dissolvedNodes, 1);
  assert.equal(rt.organization.topology.activeTools.size, 0);
  assert.equal(rt.organization.topology.nodes.size, 0);

  rt.dispose();
});

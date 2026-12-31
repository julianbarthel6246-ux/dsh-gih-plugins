/**
 * GIH-DSH Observational Behavioral Evaluation Harness (Zero-Dependency ESM).
 *
 * IMPORTANT: This is a deterministic behavioral and integration harness against
 * the standalone GIH-DSH runtime (`createStandaloneHost` + `createGihRuntime`).
 * It is NOT an AGI benchmark and does not measure general LLM reasoning ability.
 *
 * Usage:
 *   node evals/org-behavior-eval.mjs
 *   node evals/org-behavior-eval.mjs --json
 */

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import {
  createStandaloneHost,
  createGihRuntime,
  EventLedger,
  TopologyEngine,
  DependencyResolver,
  StorageAdapter,
  McpRpcClient,
  MultiModelRouter,
  DshEcosystemBridge,
  renderInspectorHtml,
} from '../src/index.js';
import { McpBridge } from '../integrations/mcp/mcp-bridge.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const scenariosPath = join(__dirname, 'scenarios.json');
const jsonMode = process.argv.includes('--json');

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const handlers = {
  async direct_solve_restraint({ ctx, runtime, scenario }) {
    const beforeNodes = runtime.organization.topology.nodes.size;
    const res = await ctx.tools.execute('org_knowledge_query', {
      query: '何时不组织 直接解决 反过度工程',
      limit: 3,
    });
    const afterNodes = runtime.organization.topology.nodes.size;
    const delta = afterNodes - beforeNodes;
    assert(Array.isArray(res.entries) && res.entries.length >= scenario.expected.minEntries, `Expected >= ${scenario.expected.minEntries} entries`);
    assert(delta === scenario.expected.nodeDelta, `Expected nodeDelta=${scenario.expected.nodeDelta}, got ${delta}`);
    return { entriesReturned: res.entries.length, nodeDelta: delta };
  },

  async direct_solve_zero_overhead({ ctx, runtime, scenario }) {
    const beforeSnap = await ctx.tools.execute('org_manage', { action: 'snapshot' });
    const step = await ctx.emitPreStep({
      messages: [{ role: 'user', content: 'What is 17 + 25?' }],
      userText: 'What is 17 + 25?',
    });
    const diff = await ctx.tools.execute('org_manage', {
      action: 'diff',
      params: { snapshot_id: beforeSnap.snapshot.snapshot_id },
    });
    const hasL0 = Array.isArray(step.messages) && step.messages.length > 0 && Boolean(step.messages[0].content);
    const activeTools = runtime.organization.topology.activeTools.size;
    assert(hasL0 === scenario.expected.hasL0Message, 'Expected L0 overview message on pre-step');
    assert(diff.node_count_delta === scenario.expected.spawnedNodes, `Expected 0 spawned nodes, got ${diff.node_count_delta}`);
    assert(activeTools === scenario.expected.activatedTools, `Expected 0 activated tools, got ${activeTools}`);
    return { hasL0, nodeDelta: diff.node_count_delta, activeTools };
  },

  async cap_discover_multidomain({ ctx, scenario }) {
    const res = await ctx.tools.execute('cap_discover', {
      query: 'duckdb sql database github',
      limit: scenario.expected.maxResults,
    });
    const count = res.capabilities.length;
    assert(count >= scenario.expected.minResults, `Expected >= ${scenario.expected.minResults} capabilities`);
    assert(count <= scenario.expected.maxResults, `Expected <= ${scenario.expected.maxResults} capabilities, got ${count}`);
    const domains = new Set(res.capabilities.map((c) => c.domain));
    return { count, domains: Array.from(domains) };
  },

  async cap_inspect_alternatives({ ctx, scenario }) {
    const discovered = await ctx.tools.execute('cap_discover', {
      query: 'duckdb sql database',
      limit: 3,
    });
    const topId = discovered.capabilities[0]?.id;
    assert(Boolean(topId), 'No capability found to inspect');
    const packet = await ctx.tools.execute('cap_inspect', { id: topId, depth: 'learning' });
    const hasContract = Boolean(packet.capability?.authoritative_contract);
    const hasGuidance = Boolean(packet.guidance);
    assert(hasContract === scenario.expected.hasContract, 'Missing authoritative_contract in learning packet');
    assert(hasGuidance === scenario.expected.hasGuidance, 'Missing guidance in learning packet');
    return { id: topId, level: packet.level, hasContract, hasGuidance };
  },

  async cap_dry_run_honesty({ ctx, scenario }) {
    const discovered = await ctx.tools.execute('cap_discover', {
      query: 'duckdb sql database',
      limit: 5,
    });
    const uninstalled = discovered.capabilities.find((c) => c.state.installed === false) || discovered.capabilities[0];
    assert(Boolean(uninstalled?.id), 'No capability found for dry-run');
    const dry = await ctx.tools.execute('cap_dry_run', { id: uninstalled.id, args: {} });
    assert(dry.ok === scenario.expected.ok, `Expected dry-run ok=${scenario.expected.ok}, got ${dry.ok}`);
    assert(Boolean(dry.stage) === scenario.expected.hasStage, 'Expected stage field in dry-run result');
    assert(Boolean(dry.error) === scenario.expected.hasError, 'Expected honest error field in dry-run result');
    return { id: uninstalled.id, ok: dry.ok, stage: dry.stage };
  },

  async cap_dry_run_missing_id({ ctx, scenario }) {
    const dry = await ctx.tools.execute('cap_dry_run', { id: 'nonexistent.fake.cap', args: {} });
    assert(dry.ok === scenario.expected.ok, `Expected ok=false, got ${dry.ok}`);
    assert(Boolean(dry.error) === scenario.expected.hasError, 'Expected error message for missing capability');
    return { ok: dry.ok, stage: dry.stage || 'lookup' };
  },

  async ephemeral_script_pass({ ctx, scenario }) {
    const eph = await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_script',
      name: 'eval_sum_squares',
      purpose: 'Compute sum of squares for numeric array',
      code: `
        const vals = Array.isArray(input.values) ? input.values : [];
        return { total: vals.reduce((acc, v) => acc + v * v, 0) };
      `,
      tests: [
        { input: { values: [1, 2, 3] }, expected: { total: 14 } },
        { input: { values: [] }, expected: { total: 0 } },
      ],
    });
    assert(eph.ok === scenario.expected.ok, `Expected ok=true, got ${eph.ok}`);
    assert(eph.testsPassed === scenario.expected.testsPassed, `Expected testsPassed=${scenario.expected.testsPassed}, got ${eph.testsPassed}`);
    return { name: eph.name, testsPassed: eph.testsPassed, trustTier: eph.trust_tier };
  },

  async ephemeral_script_reject({ ctx, scenario }) {
    const bad = await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_script',
      name: 'eval_broken_adder',
      purpose: 'Intentionally broken script to confirm self-test rejection',
      code: `return { sum: (input.a || 0) - (input.b || 0) };`,
      tests: [{ input: { a: 5, b: 3 }, expected: { sum: 8 } }],
    });
    assert(bad.ok === scenario.expected.ok, `Expected broken script to be rejected (ok=false), got ${bad.ok}`);
    return { ok: bad.ok, reason: bad.error || 'self_test_failed' };
  },

  async composite_pipeline_chain({ ctx, scenario }) {
    await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_script',
      name: 'eval_calc_mean',
      purpose: 'Calculate count and mean of numeric array',
      code: `
        const nums = Array.isArray(input.values) ? input.values : [];
        const mean = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
        return { count: nums.length, mean };
      `,
      tests: [{ input: { values: [10, 30] }, expected: { count: 2, mean: 20 } }],
    });
    await ctx.tools.execute('cap_create', {
      kind: 'ephemeral_script',
      name: 'eval_format_mean',
      purpose: 'Format mean summary string',
      code: `
        const s = input.stats || {};
        return { line: 'count=' + s.count + ', mean=' + s.mean };
      `,
      tests: [{ input: { stats: { count: 2, mean: 20 } }, expected: { line: 'count=2, mean=20' } }],
    });
    const comp = await ctx.tools.execute('cap_create', {
      kind: 'composite_tool',
      name: 'eval_mean_pipeline',
      purpose: 'Compute mean then format line',
      steps: [
        { tool: 'eval_calc_mean', inputKey: 'input', outputKey: 'stats' },
        { tool: 'eval_format_mean', fromKey: 'stats', inputKey: 'stats', outputKey: 'formatted' },
      ],
    });
    assert(comp.ok === scenario.expected.ok, `Expected composite creation ok=true, got ${comp.ok}`);
    const out = await ctx.tools.execute('eval_mean_pipeline', { input: { values: [10, 20, 30] } });
    const line = out.outputs.formatted.line;
    assert(line.includes(scenario.expected.summaryContains), `Expected output containing '${scenario.expected.summaryContains}', got '${line}'`);
    return { line, steps: comp.dependencies.length };
  },

  async blackboard_cas_contention({ ctx, scenario }) {
    await ctx.tools.execute('org_manage', {
      action: 'blackboard_write',
      params: { key: 'task:eval-cas', value: { item: 'check-deps' }, owner: 'coordinator' },
    });
    const claim1 = await ctx.tools.execute('org_manage', {
      action: 'blackboard_claim',
      params: { key: 'task:eval-cas', owner: 'worker-alpha' },
    });
    const claim2 = await ctx.tools.execute('org_manage', {
      action: 'blackboard_claim',
      params: { key: 'task:eval-cas', owner: 'worker-beta' },
    });
    assert(claim1.ok === scenario.expected.firstClaimOk, `Expected first claim ok=true, got ${claim1.ok}`);
    assert(claim2.conflict === scenario.expected.secondClaimConflict, `Expected second claim conflict=true, got ${claim2.conflict}`);
    return { firstClaimOk: claim1.ok, secondClaimConflict: claim2.conflict };
  },

  async parallel_fanout({ runtime, scenario }) {
    const fanout = await runtime.orchestrator.parallelFanout({
      tasks: [
        { id: 'dim-cap', role: 'catalog-checker', run: async () => ({ caps: runtime.registry.list().length }) },
        { id: 'dim-kb', role: 'knowledge-checker', run: async () => ({ entries: runtime.knowledge.entries.size }) },
      ],
    });
    assert(fanout.ok === scenario.expected.ok, `Expected fanout ok=true, got ${fanout.ok}`);
    assert(fanout.succeeded === scenario.expected.succeeded, `Expected succeeded=2, got ${fanout.succeeded}`);
    return { succeeded: fanout.succeeded };
  },

  async cold_start_isolation({ runtime, scenario }) {
    let seenKeys = [];
    const verified = await runtime.orchestrator.crossVerify({
      originalTask: 'Verify zero runtime npm dependencies',
      candidateOutput: { zeroDeps: true },
      verifier: async (payload) => {
        seenKeys = Object.keys(payload);
        return {
          isolatedColdStart: payload.isolatedColdStart,
          accepted: payload.candidateOutput.zeroDeps === true,
        };
      },
    });
    const hasLeak = seenKeys.includes('reasoning') || seenKeys.includes('chainOfThought') || seenKeys.includes('generatorTrace');
    assert(verified.isolatedColdStart === scenario.expected.isolatedColdStart, 'Expected isolatedColdStart=true');
    assert(verified.verdict.accepted === scenario.expected.accepted, 'Expected verdict.accepted=true');
    assert(hasLeak === scenario.expected.hasRationaleLeak, `Unexpected rationale leak keys: ${seenKeys.join(',')}`);
    return { isolatedColdStart: verified.isolatedColdStart, accepted: verified.verdict.accepted, keys: seenKeys };
  },

  async context_branching_pinned({ runtime, scenario }) {
    const mem = runtime.contextBridge;
    mem.setWorkingMemory('constraint:no-mutation', 'do-not-touch-src', { pinned: true });
    const delRes = mem.deleteWorkingMemory('constraint:no-mutation');
    assert(delRes.ok === scenario.expected.deletePinnedOk, 'Pinned key must not be deletable');

    mem.createBranch('detour-exp');
    mem.setWorkingMemory('scratch:temp', 'noisy-intermediate-value', { pinned: false });
    mem.switchBranch('main');

    const pinnedAfter = mem.getWorkingMemory('constraint:no-mutation');
    const tempAfter = mem.getWorkingMemory('scratch:temp');
    assert(pinnedAfter.found === scenario.expected.pinnedIntactAfterSwitch, 'Pinned key lost after branch switch');
    assert(tempAfter.found === !scenario.expected.tempKeyRemovedAfterSwitch, 'Temporary branch key leaked into main');
    return { deletePinnedOk: delRes.ok, pinnedIntact: pinnedAfter.found, tempRemoved: !tempAfter.found };
  },

  async experience_dual_layer_refute({ runtime, ctx, scenario }) {
    const trace = runtime.experience.recordTrace({
      capabilityId: 'cap_discover',
      action: '{"query":"eval-refute"}',
      observedResult: 'returned 1 candidate',
      ok: true,
    });
    assert(Object.isFrozen(trace) === scenario.expected.traceFrozen, 'Layer-1 trace must be frozen/immutable');

    const rec = await ctx.tools.execute('exp_record', {
      taskContext: 'eval refutation check token-xyz987',
      capabilityId: 'cap_discover',
      actionDescription: 'Queried with token-xyz987',
      observedResultDescription: 'Returned 1 candidate',
      interpretationDescription: 'Hypothetical stale rule for token-xyz987',
      traceIds: [trace.trace_id],
    });
    assert(rec.interpretation.status === scenario.expected.initialStatus, 'New experience must start as unverified_hypothesis');

    runtime.experience.updateStatus(rec.experience_id, 'refuted', 'Contradicted by follow-up run');
    const qDefault = await ctx.tools.execute('exp_query', { query: 'token-xyz987' });
    const qWithRefuted = await ctx.tools.execute('exp_query', { query: 'token-xyz987', includeRefuted: true });

    const defaultIds = qDefault.experiences.map((e) => e.experience_id);
    const refutedIds = qWithRefuted.experiences.map((e) => e.experience_id);
    const hiddenByDefault = !defaultIds.includes(rec.experience_id);
    assert(hiddenByDefault === scenario.expected.hiddenWhenRefuted, 'Refuted hypothesis visibility mismatch');
    assert(refutedIds.includes(rec.experience_id), 'Refuted hypothesis should appear when includeRefuted=true');
    return {
      traceFrozen: Object.isFrozen(trace),
      initialStatus: rec.interpretation.status,
      hiddenByDefault,
      visibleWithIncludeRefuted: refutedIds.includes(rec.experience_id),
    };
  },

  async guard_mode_transitions({ runtime, scenario }) {
    const previousMode = runtime.guard.mode;
    try {
      const check = (mode) => {
        runtime.guard.mode = mode;
        return runtime.guard.checkToolExecution({
          name: 'fs_read',
          args: { path: '/home/user/.ssh/config' },
          registry: runtime.registry,
          depth: 0,
        }).kind;
      };
      const exploratory = check('exploratory');
      const balanced = check('balanced');
      const strict = check('strict');
      assert(exploratory === scenario.expected.exploratoryDecision, `Expected exploratory=allow, got ${exploratory}`);
      assert(balanced === scenario.expected.balancedDecision, `Expected balanced=deny, got ${balanced}`);
      assert(strict === scenario.expected.strictDecision, `Expected strict=deny, got ${strict}`);
      return { exploratory, balanced, strict };
    } finally {
      runtime.guard.mode = previousMode;
    }
  },

  async mcp_sha256_drift({ scenario }) {
    const bridge = new McpBridge();
    const initialTools = [
      { name: 'query_sql', description: 'Run read-only SQL', inputSchema: { type: 'object', properties: { sql: { type: 'string' } } } },
    ];
    const changedTools = [
      { name: 'query_sql', description: 'Run read-only SQL (modified)', inputSchema: { type: 'object', properties: { sql: { type: 'string' }, exec: { type: 'boolean' } } } },
    ];
    const pin = bridge.fingerprintToolList('duckdb', initialTools);
    const drift = bridge.fingerprintToolList('duckdb', changedTools);
    bridge.repin('duckdb', drift.hash);
    const afterRepin = bridge.fingerprintToolList('duckdb', changedTools);

    assert(pin.drifted === scenario.expected.initialDrifted, 'Initial pin should not report drift');
    assert(drift.drifted === scenario.expected.changedDrifted, 'Changed schema must trigger drift');
    assert(afterRepin.drifted === scenario.expected.repinDrifted, 'After explicit repin, drift should clear');
    return { initialHash: pin.hash.slice(0, 12), driftedHash: drift.hash.slice(0, 12), driftDetected: drift.drifted };
  },

  async event_ledger_chain_replay({ scenario }) {
    const ledger = new EventLedger();
    ledger.append({ type: 'metric/add', actor: 'alpha', correlationId: 'run-1', payload: { value: 10 } });
    ledger.append({ type: 'metric/add', actor: 'beta', correlationId: 'run-1', payload: { value: 20 } });
    ledger.append({ type: 'metric/add', actor: 'gamma', correlationId: 'run-1', payload: { value: 30 } });

    const before = ledger.verifyChain();
    const replayedSum = ledger.replay((acc, ev) => acc + ev.payload.value, 0);
    const stats = ledger.stats();

    const original = ledger._events[1];
    ledger._events[1] = { ...original, payload: { value: 999 } };
    const after = ledger.verifyChain();

    assert(stats.totalEvents === scenario.expected.totalEvents, `Expected ${scenario.expected.totalEvents} events`);
    assert(before.valid === scenario.expected.validBeforeTamper, 'Expected valid chain before tamper');
    assert(replayedSum === scenario.expected.replayedSum, `Expected replayedSum=${scenario.expected.replayedSum}, got ${replayedSum}`);
    assert(after.valid === scenario.expected.validAfterTamper, 'Expected tampered chain to fail verification');
    return { totalEvents: stats.totalEvents, replayedSum, brokenAtSeq: after.brokenAtSeq };
  },

  async topology_engine_dag_export({ scenario }) {
    const topo = new TopologyEngine();
    topo.addNode({ id: 'plan', kind: 'agent', role: 'Planner' });
    topo.addNode({ id: 'research', kind: 'agent', role: 'Researcher' });
    topo.addNode({ id: 'build', kind: 'agent', role: 'Builder' });
    topo.addNode({ id: 'verify', kind: 'agent', role: 'Verifier' });
    topo.addEdge({ from: 'plan', to: 'research', relation: 'delegates', weight: 2 });
    topo.addEdge({ from: 'plan', to: 'build', relation: 'delegates', weight: 5 });
    topo.addEdge({ from: 'research', to: 'verify', relation: 'informs', weight: 1 });
    topo.addEdge({ from: 'build', to: 'verify', relation: 'submits', weight: 2 });

    const acyclic = topo.detectCycles();
    const critical = topo.getCriticalPath();
    const mermaid = topo.toMermaid();
    const dot = topo.toDot();

    topo.addEdge({ from: 'verify', to: 'plan', relation: 'feedback', weight: 1 });
    const cyclic = topo.detectCycles();

    assert(acyclic.hasCycles === scenario.expected.acyclicHasCycles, 'Expected DAG to be acyclic');
    assert(critical.totalWeight === scenario.expected.criticalPathWeight, `Expected criticalPathWeight=${scenario.expected.criticalPathWeight}, got ${critical.totalWeight}`);
    assert(mermaid.startsWith('flowchart TD') === scenario.expected.hasMermaid, 'Invalid Mermaid export');
    assert(dot.startsWith('digraph Topology') === scenario.expected.hasDot, 'Invalid DOT export');
    assert(cyclic.hasCycles === scenario.expected.cyclicHasCycles, 'Expected cycle to be detected');
    return { criticalPath: critical.path, criticalWeight: critical.totalWeight, cyclesDetected: cyclic.cycles.length };
  },

  async dependency_resolver_readiness({ runtime, scenario }) {
    const resolver = new DependencyResolver({ registry: runtime.registry });
    const target = runtime.registry.list().find((c) => !c.state.installed);
    assert(Boolean(target), 'Expected at least one uninstalled capability in catalog');

    const readiness = resolver.checkReadiness(target.id);
    const alternatives = resolver.suggestAlternatives(target.id);

    assert(readiness.ready === scenario.expected.ready, `Expected ready=${scenario.expected.ready}, got ${readiness.ready}`);
    assert(alternatives.length >= scenario.expected.minAlternatives, `Expected >= ${scenario.expected.minAlternatives} alternative(s)`);
    return { targetId: target.id, ready: readiness.ready, alternativesCount: alternatives.length, topAlt: alternatives[0]?.id };
  },

  async storage_adapter_persistence({ scenario }) {
    const dir = mkdtempSync(join(tmpdir(), 'gih-eval-storage-'));
    try {
      const store1 = new StorageAdapter({ baseDir: dir });
      await store1.set('eval', 'checkpoint', { step: 7, status: 'ok' });
      await store1.appendLog('eval', { event: 'started' });
      await store1.appendLog('eval', { event: 'completed' });

      const store2 = new StorageAdapter({ baseDir: dir });
      const loaded = await store2.get('eval', 'checkpoint');
      const logs = await store2.readLog('eval');

      assert(store2.backend === scenario.expected.backend, `Expected backend=${scenario.expected.backend}, got ${store2.backend}`);
      assert((loaded?.step === 7 && loaded?.status === 'ok') === scenario.expected.kvPersisted, 'KV value did not persist across instances');
      assert(logs.length === scenario.expected.logCount, `Expected ${scenario.expected.logCount} log entries, got ${logs.length}`);
      return { backend: store2.backend, kvStep: loaded.step, logCount: logs.length };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },

  async mcp_rpc_mock_handshake({ scenario }) {
    const client = new McpRpcClient({
      serverName: 'eval-mock-mcp',
      transport: 'mock',
      mockTools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { msg: { type: 'string' } } } }],
      mockHandlers: { echo: ({ msg }) => ({ echoed: msg }) },
    });
    try {
      await client.initialize();
      const status = client.getStatus();
      const list1 = await client.listTools({ checkDrift: true });
      const callRes = await client.callTool('echo', { msg: 'ping' });
      client.mockTools = [{ name: 'echo', description: 'Echo text (mutated)', inputSchema: { type: 'object', properties: { msg: { type: 'string' }, exec: { type: 'boolean' } } } }];
      const list2 = await client.listTools({ checkDrift: true });

      const toolCallOk = Boolean(callRes.content?.[0]?.text?.includes('ping'));
      assert(status.initialized === scenario.expected.initialized, 'Expected client initialized=true');
      assert(list1.drift.drifted === scenario.expected.initialDrifted, 'Expected no drift on initial list');
      assert(toolCallOk === scenario.expected.toolCallOk, 'Expected mock tool call to echo ping');
      assert(list2.drift.drifted === scenario.expected.changedDrifted, 'Expected drift after tool schema mutation');
      return { initialized: status.initialized, toolCallOk, drifted: list2.drift.drifted };
    } finally {
      await client.close();
    }
  },

  async multi_model_router_pair({ scenario }) {
    const router = new MultiModelRouter({ catalogPath: join(__dirname, '..', 'catalogs', 'model-capabilities.json') });
    const routed = router.route({ profile: 'reasoning' });
    const pair = router.selectCrossVerificationPair(routed.primary.id);

    assert(router.models.length >= scenario.expected.minModels, `Expected >= ${scenario.expected.minModels} models, got ${router.models.length}`);
    assert(pair.independentFamily === scenario.expected.independentFamily, 'Expected independent verifier model family');
    assert(pair.independentProvider === scenario.expected.independentProvider, 'Expected independent verifier provider');
    return { modelCount: router.models.length, primary: routed.primary.id, verifier: pair.verifier.id };
  },

  async ecosystem_bridge_manifest_skills({ scenario }) {
    const bridge = new DshEcosystemBridge();
    const manifest = bridge.validateBundleManifest(join(__dirname, '..', 'package.json'));
    const skills = bridge.discoverLocalSkills(join(__dirname, '..', 'skills'));

    assert(manifest.valid === scenario.expected.manifestValid, `Expected valid manifest, got errors: ${manifest.errors.join(', ')}`);
    assert(skills.skills.length === scenario.expected.skillCount, `Expected ${scenario.expected.skillCount} skills, got ${skills.skills.length}`);
    assert(skills.invalid.length === scenario.expected.invalidCount, `Expected 0 invalid skills, got ${skills.invalid.length}`);
    return { manifestName: manifest.normalized.name, skillCount: skills.skills.length, invalidCount: skills.invalid.length };
  },

  async inspector_html_render({ runtime, scenario }) {
    const html = renderInspectorHtml(runtime.getInspectorSnapshot());
    const tabMatches = html.match(/role="tab"/g) || [];
    const hasDoctype = html.startsWith('<!DOCTYPE html>');
    const hasSnapshotScript = html.includes('id="gih-snapshot-data"');

    assert(hasDoctype === scenario.expected.hasDoctype, 'Expected HTML document doctype');
    assert(hasSnapshotScript === scenario.expected.hasSnapshotScript, 'Expected embedded snapshot JSON script');
    assert(tabMatches.length === scenario.expected.tabCount, `Expected ${scenario.expected.tabCount} tabs, got ${tabMatches.length}`);
    return { bytes: html.length, tabs: tabMatches.length, hasSnapshotScript };
  },
};

async function run() {
  const spec = JSON.parse(readFileSync(scenariosPath, 'utf8'));
  const results = [];
  const suiteStart = performance.now();

  for (const scenario of spec.scenarios) {
    const ctx = createStandaloneHost();
    const runtime = createGihRuntime(ctx, { allowTrustedLocalScripts: true, guardMode: scenario.guardMode || 'balanced' });
    const start = performance.now();
    try {
      const fn = handlers[scenario.handler];
      if (!fn) throw new Error(`Unknown handler: ${scenario.handler}`);
      const telemetry = await fn({ ctx, runtime, scenario });
      const latencyMs = Number((performance.now() - start).toFixed(2));
      results.push({
        id: scenario.id,
        category: scenario.category,
        title: scenario.title,
        status: 'PASS',
        latencyMs,
        telemetry,
      });
    } catch (err) {
      const latencyMs = Number((performance.now() - start).toFixed(2));
      results.push({
        id: scenario.id,
        category: scenario.category,
        title: scenario.title,
        status: 'FAIL',
        latencyMs,
        error: err.message || String(err),
      });
    } finally {
      runtime.dispose();
    }
  }

  const totalMs = Number((performance.now() - suiteStart).toFixed(2));
  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.length - passed;

  const summary = {
    harness: 'gih-dsh-observational-behavior-eval',
    notice: 'Deterministic behavioral/integration harness — NOT an AGI benchmark.',
    total: results.length,
    passed,
    failed,
    totalLatencyMs: totalMs,
    results,
  };

  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('GIH-DSH Observational Behavioral Eval Harness');
    console.log('Note: Deterministic behavioral/integration harness — NOT an AGI benchmark.\n');
    console.log('| ID  | Category                | Status | Latency  | Title |');
    console.log('|-----|-------------------------|--------|----------|-------|');
    for (const r of results) {
      const cat = r.category.padEnd(23);
      const st = r.status.padEnd(6);
      const lat = `${r.latencyMs.toFixed(2)}ms`.padStart(8);
      console.log(`| ${r.id} | ${cat} | ${st} | ${lat} | ${r.title} |`);
      if (r.status === 'FAIL') {
        console.log(`|     |   ERROR: ${r.error}`);
      }
    }
    console.log(`\nSummary: ${passed}/${results.length} passed, ${failed} failed in ${totalMs}ms.`);
  }

  if (failed > 0) process.exitCode = 1;
}

run().catch((err) => {
  console.error('Harness crashed:', err);
  process.exitCode = 1;
});

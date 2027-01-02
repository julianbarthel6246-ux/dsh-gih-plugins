import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createGihRuntime, createStandaloneHost } from '../../src/index.js';
import { CapabilityRegistry } from '../../src/capability-registry.js';
import { CapabilityAwareness } from '../../src/capability-awareness.js';
import { CapabilityAlgebraExecutor, verifyAlgebraGraph } from '../../src/capability-algebra.js';
import { optionalTools } from '../../src/local-tools.js';
import { ContextMemoryBridge } from '../../src/context-memory-bridge.js';
import { ExperienceStore } from '../../src/experience-store.js';
import { TopologyEngine } from '../../src/topology-engine.js';
import { LightGuard } from '../../src/light-guard.js';
import { validateCapabilityContract, checkHostCompatibility, generatePluginScaffold } from '../../src/sdk.js';
import { buildInspectorSnapshot, renderInspectorHtml } from '../../client/inspector-renderer.js';
import { McpRpcClient } from '../../integrations/mcp/mcp-rpc-client.js';

const getLocalTool = (name) => optionalTools.find((t) => t.name === name);

test('v3 audit: sdk validates name type, rejects prerelease mismatch, and escapes scaffold description', async () => {
  assert.equal(validateCapabilityContract({ name: Symbol('bad'), description: 'valid desc', parameters: {}, execute() {} }).ok, false);
  assert.equal(checkHostCompatibility({ name: 'x', type: 'module', main: './a.js', engines: { dsh: '0.4.0-rc.1' } }, '0.4.0-rc.2').compatible, false);
  assert.equal(checkHostCompatibility({ name: 'x', type: 'module', main: './a.js', engines: { dsh: '10.4.0' } }, '0.4.0-rc.2').compatible, false);
  assert.equal(checkHostCompatibility({ name: 'x', type: 'module', main: './a.js', engines: { dsh: '0.4.0-rc.2' } }, '0.4.0-rc.2').compatible, true);
  const dual = { name: 'x', type: 'module', main: './a.js', engines: { dsh: '0.3.0-rc.5 || 0.4.0-rc.2' } };
  assert.equal(checkHostCompatibility(dual, '0.3.0-rc.5').compatible, true);
  assert.equal(checkHostCompatibility(dual, '0.4.0-rc.2').compatible, true);
  assert.equal(checkHostCompatibility(dual, '0.3.0-rc.4').compatible, false);
  assert.equal(checkHostCompatibility(dual, '0.4.0-rc.1').compatible, false);
  assert.equal(checkHostCompatibility(dual, '0.4.1-alpha.1').compatible, false);
  const repoPkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(checkHostCompatibility(repoPkg, '0.3.0-rc.5').compatible, true);
  assert.equal(checkHostCompatibility(repoPkg, '0.4.0-rc.2').compatible, true);
  const metaRt = createGihRuntime(null, { lazyBootstrap: true });
  try {
    assert.equal(metaRt.registry.get('cap_discover').version, repoPkg.version);
  } finally {
    metaRt.dispose();
  }

  const tmp = mkdtempSync(join(tmpdir(), 'gih-v3-sdk-'));
  try {
    const sc = generatePluginScaffold({ name: 'esc-test', targetDir: tmp, description: "a'b\nc\\d" });
    const src = await import('node:fs').then((fs) => fs.readFileSync(join(sc.dir, 'src', 'index.js'), 'utf8'));
    assert.ok(src.includes(JSON.stringify("a'b\nc\\d")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v3 audit: capability-registry failed lazy load does not poison _catalogLoaded and preserves degraded state', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'gih-v3-reg-'));
  const file = join(tmp, 'cat.json');
  try {
    const reg = new CapabilityRegistry({ lazyCatalogPath: file });
    assert.throws(() => reg.ensureCatalogLoaded());
    writeFileSync(file, JSON.stringify({ entries: [{ id: 't1', name: 't1', domain: 'd', kind: 'tool', purpose: 'p' }] }));
    reg.ensureCatalogLoaded();
    assert.ok(reg.get('t1'));
    reg.setLifecycleState('t1', 'degraded');
    reg.setState('t1', { visible: false });
    assert.equal(reg.get('t1').lifecycle_state, 'degraded');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v3 audit: light-guard inspects object keys for sensitive credential paths', () => {
  const guard = new LightGuard({ mode: 'balanced' });
  const dec = guard.checkToolExecution({ name: 't', args: { '/home/user/.ssh/id_rsa': 'secret' } });
  assert.equal(dec.kind, 'deny');
});

test('v3 audit: capability-algebra rejects missing checkpoint, enforces mid-task auth, safe aggregate & retry', async () => {
  const reg = new CapabilityRegistry();
  reg.register({
    id: 'cap_a',
    name: 'cap_a',
    domain: 'd',
    kind: 'tool',
    version: '1.0.0',
    permissions: [],
    state: { installed: true, enabled: true, authorized: true },
  });

  const exec = new CapabilityAlgebraExecutor({
    registry: reg,
    invoker: async () => ({ ok: true }),
  });

  const missingCp = await exec.execute({ op: 'call', capability: 'cap_a' }, {}, { resumeCheckpointId: 'missing' });
  assert.equal(missingCp.ok, false);
  assert.equal(missingCp.code, 'CHECKPOINT_NOT_FOUND');

  // Mid-task de-authorization
  const seqExec = new CapabilityAlgebraExecutor({
    registry: reg,
    invoker: async () => {
      reg.setState('cap_a', { authorized: false });
      return { ok: true };
    },
  });
  const deauth = await seqExec.execute(
    { op: 'serial', steps: [{ op: 'call', capability: 'cap_a' }, { op: 'call', capability: 'cap_a' }] },
    {}
  );
  assert.equal(deauth.ok, false);

  // Re-authorize and test aggregate empty/proto safety + retry maxAttempts: 0
  reg.setState('cap_a', { authorized: true });
  const aggRes = await exec.execute(
    { op: 'aggregate', source: '$input.items', reducer: 'group_by', field: 'k' },
    { items: [{ k: 'toString' }, { k: '__proto__' }] }
  );
  assert.equal(aggRes.ok, true);
  assert.equal(aggRes.value.toString.length, 1);

  const minEmpty = await exec.execute(
    { op: 'aggregate', source: '$input.items', reducer: 'min' },
    { items: [] }
  );
  assert.equal(minEmpty.ok, true);
  assert.equal(minEmpty.value, null);

  assert.equal(verifyAlgebraGraph({ op: 'call', capability: 'cap_a' }, reg).ok, true);
  reg.setState('cap_a', { authorized: undefined });
  assert.equal(verifyAlgebraGraph({ op: 'call', capability: 'cap_a' }, reg).ok, false);
});

test('v3 audit: local-tools prototype safety, overflow, duplicate graph nodes, text_diff limit & empty lineCount', async () => {
  await assert.rejects(
    () => getLocalTool('gih_unit_convert').execute({ input: { value: 1, from: 'toString', to: 'constructor' } }),
    (e) => e.gihDiagnostic?.code === 'RUNTIME_CONSTRAINT_VIOLATION'
  );
  await assert.rejects(
    () => getLocalTool('gih_math_stats').execute({ input: { values: [1e308, 1e308] } }),
    (e) => e.gihDiagnostic?.code === 'RUNTIME_CONSTRAINT_VIOLATION'
  );
  await assert.rejects(
    () => getLocalTool('gih_graph_analyze').execute({ input: { nodes: ['a'], edges: 123 } }),
    (e) => e.gihDiagnostic?.code === 'RUNTIME_CONSTRAINT_VIOLATION'
  );
  const gRes = await getLocalTool('gih_graph_analyze').execute({ input: { nodes: ['a', 'a'], edges: [] } });
  assert.deepEqual(gRes.topologicalOrder, ['a']);

  const csvRes = await getLocalTool('gih_csv_parse').execute({ input: { text: '__proto__,a\n1,2' } });
  assert.equal(Object.hasOwn(csvRes.rows[0], '__proto__'), true);
  assert.equal(csvRes.rows[0]['__proto__'], 1);

  await assert.rejects(
    () => getLocalTool('gih_text_diff').execute({ input: { before: 'x'.repeat(100001), after: '' } }),
    (e) => e.gihDiagnostic?.code === 'RUNTIME_CONSTRAINT_VIOLATION'
  );

  const codeRes = await getLocalTool('gih_code_inspect').execute({ input: { code: '' } });
  assert.equal(codeRes.lineCount, 0);
});

test('v3 audit: context-memory preserves pin on force & prunes TTL on switchBranch', async () => {
  const cm = new ContextMemoryBridge();
  cm.setWorkingMemory('p', 1, { pinned: true });
  cm.setWorkingMemory('p', 2, { force: true });
  assert.equal(cm.deleteWorkingMemory('p').ok, false);

  cm.setWorkingMemory('temp', 'bye', { ttlMs: 15 });
  cm.createBranch('alt');
  await new Promise((r) => setTimeout(r, 30));
  const back = cm.switchBranch('main');
  assert.equal(back.restoredKeys.includes('temp'), false);
});

test('v3 audit: experience-store rejects non-executed refute, deduplicates, and YAML-escapes skill draft', () => {
  const es = new ExperienceStore();
  const tOk = es.recordTrace({ capabilityId: 'a: b/\nfoo', version: '1.0', action: 'run', ok: true, executed: true });
  const tNoExec = es.recordTrace({ capabilityId: 'a: b/\nfoo', version: '1.0', action: 'dry', ok: false, executed: false });
  const exp = es.recordExperience({
    capabilityId: 'a: b/\nfoo',
    version: '1.0',
    taskContext: 'ctx',
    actionDescription: 'act',
    description: 'desc',
    traceIds: [tOk.trace_id],
  });
  const badRef = es.refuteWithCounterexample(exp.experience_id, { counterexampleTraceId: tNoExec.trace_id });
  assert.equal(badRef.ok, false);

  // v3.1: same supporting trace cannot refute itself; counterexample must be an independent executed trace
  const selfRef = es.refuteWithCounterexample(exp.experience_id, { counterexampleTraceId: tOk.trace_id, conflictBasis: 'same trace' });
  assert.equal(selfRef.ok, false);
  const tCe = es.recordTrace({ capabilityId: 'a: b/\nfoo', version: '1.0', action: 'run-ce', ok: false, executed: true, error: 'runtime failure' });
  es.refuteWithCounterexample(exp.experience_id, { counterexampleTraceId: tCe.trace_id, conflictBasis: 'independent counterexample' });
  const dupRef = es.refuteWithCounterexample(exp.experience_id, { counterexampleTraceId: tCe.trace_id, conflictBasis: 'duplicate counterexample' });
  assert.equal(dupRef.experience.evidence.counterexample_trace_ids.length, 1);

  const exp2 = es.recordExperience({
    capabilityId: 'a: b/\nfoo',
    version: '1.0',
    taskContext: 'ctx2',
    actionDescription: 'act2',
    description: 'desc2',
    traceIds: [tOk.trace_id],
  });
  // v3.1 strict gate: bare traceId without verification checker is rejected
  const bareVerify = es.updateStatus(exp2.experience_id, 'verified', 'self report');
  assert.equal(bareVerify.ok, false);
  assert.equal(bareVerify.code, 'VERIFICATION_EVIDENCE_REQUIRED');
  const verified = es.updateStatus(exp2.experience_id, 'verified', 'independent check passed', {
    verification: {
      checkerType: 'independent_checker',
      targetTraceId: tOk.trace_id,
      assertion: 'output matched expected schema',
      checkResult: 'passed',
    },
  });
  assert.equal(verified.ok, true);
  const draft = es.promoteToSkillDraft(exp2.experience_id);
  assert.equal(draft.ok, true);
  assert.equal(draft.name.endsWith('-'), false);
  assert.ok(draft.content.includes('description: "Verified operational note for'));
});

test('v3 audit: topology-engine avoids delimiter collision on -> node IDs', () => {
  const te = new TopologyEngine();
  for (const id of ['a', 'b->c', 'a->b', 'c']) te.addNode({ id });
  te.addEdge({ from: 'a', to: 'b->c' });
  te.addEdge({ from: 'a->b', to: 'c' });
  assert.equal(te.edges.size, 2);
  te.removeEdge('a', 'b->c');
  assert.equal(te.edges.size, 1);
});

test('v3 audit: buildInspectorSnapshot matches live createGihRuntime()', () => {
  const host = createStandaloneHost();
  const rt = createGihRuntime(host, { lazyBootstrap: true });
  rt.contextBridge.setWorkingMemory('goal', 'audit', { pinned: true });
  const t = rt.experience.recordTrace({ capabilityId: 'gih_tokenize', action: 'run', ok: true });
  rt.experience.recordExperience({
    capabilityId: 'gih_tokenize',
    taskContext: 't',
    actionDescription: 'a',
    description: 'worked',
    traceIds: [t.trace_id],
  });
  const snap = buildInspectorSnapshot(rt, { profile: 'audit-live' });
  assert.equal(snap.blackboard.length, 1);
  assert.equal(snap.experiences.length, 1);
  const html = renderInspectorHtml(snap);
  assert.ok(html.includes('audit-live'));
  assert.ok(rt.renderInspectorHtml().includes('goal'));
});

test('v3 audit: McpRpcClient ignores JSON null stdout line & non-JSON SSE keepalive', () => {
  const client = new McpRpcClient({ transport: 'stdio', command: 'echo' });
  assert.doesNotThrow(() => client._handleStdioLine('null'));
  const res = client._parseSseResponse('data: keepalive\n\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n', { id: 7, method: 'ping' });
  assert.deepEqual(res, { jsonrpc: '2.0', id: 7, result: { ok: true } });
});

test('v3.1: proactive hints are off by default, never inject forced first-steps or visual keyword routers, and skip trivial pings', () => {
  const defaultRt = createGihRuntime(null, { lazyBootstrap: false });
  const optInRt = createGihRuntime(null, { enableProactiveHints: true, lazyBootstrap: false });
  try {
    const visualPrompt = '在当前目录用 HTML/CSS/SVG 写一个单文件 index.html，画一只鹈鹕骑自行车。';
    // Default runtime never injects unsolicited hints
    assert.equal(defaultRt.awareness.suggestForContext(visualPrompt), null);

    // Even when explicitly enabled, no forced 【GIH 执行指引】, no 起步两步, no VISUAL_TASK_RE routing
    const optInHint = optInRt.awareness.suggestForContext(visualPrompt);
    if (optInHint) {
      assert.equal(optInHint.advisoryOnly, true);
      assert.doesNotMatch(optInHint.note, /【GIH 执行指引】|起步两步/);
      assert.doesNotMatch(optInHint.candidates.join('\n'), /web\.browser\.playwright|data\.sql\.duckdb/);
    }

    for (const trivial of ['hi', '你好', '谢谢', '1+1', 'ok']) {
      assert.equal(optInRt.awareness.suggestForContext(trivial), null, `expected null for ${trivial}`);
    }

    const patchYml = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8');
    const assistedYml = readFileSync(new URL('../../profiles/gih-assisted.patch.yml', import.meta.url), 'utf8');
    assert.match(assistedYml, /workMode:\s*assisted/);
    assert.match(patchYml, /resourcePreference:\s*balanced/);
    assert.match(patchYml, /maxManagedConcurrent:\s*10/);
    assert.doesNotMatch(patchYml, /enableProactiveHints:\s*true/);
    assert.ok(existsSync(new URL('../../examples/showcase/pelican-bicycle/baseline.html', import.meta.url)));
    assert.ok(existsSync(new URL('../../examples/showcase/pelican-bicycle/with-gih.html', import.meta.url)));
  } finally {
    defaultRt.dispose();
    optInRt.dispose();
  }
});

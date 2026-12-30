import test from 'node:test';
import assert from 'node:assert/strict';
import {createStandaloneHost,createGihRuntime,CapabilityRegistry} from '../../src/index.js';

function fixture(t) {
  const host = createStandaloneHost();
  const rt = createGihRuntime(host);
  t.after(()=>host.dispose());
  return {rt,host,invoke:(name,args)=>host.tools.execute(name,args)};
}
test('Model preview has no side effects, and a declaration without a live executor is not activation',async t=>{
  const {rt,invoke}=fixture(t);
  const preview = await invoke('cap_dry_run',{id:'ctx_manage',args:{action:'mem_set',params:{key:'k',value:'do not persist'}}});
  assert.equal(preview.executed,false);
  assert.equal(rt.contextBridge.getWorkingMemory('k').found,false);
  rt.registry.register({id:'declared',name:'declared',state:{installed:true,enabled:true,authorized:true}});
  const a=await invoke('org_manage',{action:'activate_tools',params:{ids:['declared']}});
  assert.equal(a.ok,false);
  assert.equal(a.skipped[0].reason,'unbound');
});
test('Trusted fixture code is opt-in, not a model input or profile mode',async t=>{
  const {rt,invoke}=fixture(t);
  for (const kind of ['ephemeral_script','ephemeral_python']) {
    const res=await invoke('cap_create',{kind, name:'demo',code:'return 2',allowTrustedLocalScripts:true});
    assert.equal(res.ok,false);
    assert.equal(rt.registry.get('demo'),undefined);
    assert.equal(rt.experience.traces.at(-1).ok,false);
  }
});
test('No automatic raw payloads and missing/non-matching evidence is rejected',async t=>{
  const {rt,invoke}=fixture(t);
  await invoke('ctx_manage',{action:'mem_set',params:{key:'example',value:'private_test_payload'}});
  await invoke('ctx_manage',{action:'mem_get',params:{key:'example'}});
  assert.ok(!JSON.stringify(rt.experience.traces).includes('private_test_payload'));
  for (const traceIds of [[], ['missing'], [rt.experience.traces[0].trace_id]]) {
    await assert.rejects(invoke('exp_record',{capabilityId:'cap_discover',traceIds}),/Evidence/);
  }
});
test('Every static entry defaults to reference-only, and contract changes track descriptions',t=>{
  const {rt}=fixture(t);
  const refs=rt.registry.list().filter(x=>x.binding==='reference');
  assert.equal(refs.length,200);
  assert.ok(refs.every(c=>!c.state.installed && !c.state.authorized && !c.state.visible));
  assert.equal(rt.awareness.inspect('data.sql.duckdb').authoritative_contract.interface,null);
  const reg=new CapabilityRegistry();
  reg.register({name:'t',id:'t',purpose:'old'});
  assert.equal(reg.register({name:'t',id:'t',purpose:'new'}).hash_drifted,true);
});
test('Activation cannot alter a meta-tool or a captured snapshot, and withdrawal blocks dispatch',async t=>{
  const {rt,host,invoke}=fixture(t);
  const id='gih_tokenize';
  const cmd=(action,params)=>invoke('org_manage',{action,params});
  await assert.rejects(invoke(id,{input:{text:'x'}}),/not authorized/);
  const s=await cmd('snapshot');
  s.snapshot.activeTools.push(id);
  await cmd('activate_tools',{ids:[id]});
  await host.emitPreStep({messages:[]});
  assert.deepEqual(rt.adapter.getFrozenActiveTools(),[id]);
  await cmd('deactivate_tools',{ids:['cap_inspect']});
  assert.equal(rt.registry.get('cap_inspect').state.visible,true);
  await cmd('rollback_topology',{snapshot_id:s.snapshot.snapshot_id});
  await assert.rejects(invoke(id,{input:{text:'x'}}),/not authorized/);
});

import {McpRpcClient} from '../../src/index.js';
test('MCP paginated tool lists are checked as a whole and changes suspend callTool until reviewed',async()=>{
  const c=new McpRpcClient({transport:'mock',timeoutMs:1200});
  assert.equal(c.requestTimeoutMs,1200);
  let changed=false, calls=0;
  c.sendRequest=async(method,p)=>{
    if(method==='tools/call'){ calls++; return {result:{}}; }
    return {result:p?.cursor?{tools:[{name:'page2',description:changed?'changed':'original'}]}:
      {tools:[{name:'page1'}],nextCursor:'more'}};
  };
  assert.equal((await c.listTools()).tools.length,2);
  await c.callTool('page2');
  changed=true;
  assert.equal((await c.listTools()).drift.drifted,true);
  await assert.rejects(c.callTool('page1'),/accepted catalog/);
  await c.listTools({checkDrift:false});
  await assert.rejects(c.callTool('page1'),/accepted catalog/);
  assert.equal(calls,1);
  await c.close();
});
test('External requirements remain visible but are not mistaken for tool IDs', t=>{
  const {rt}=fixture(t);
  const plan=rt.dependencyResolver.planActivation(['core.search.ripgrep']);
  assert.ok(!plan.missingCapabilities.includes('rg'));
  assert.ok(plan.steps[0].externalRequirementsUnverified.includes('rg'));
  assert.equal(plan.canActivateAll,false);
});

test('A host declaration takes priority over a reference and withdrawal restores only the reference',t=>{
  const {rt}=fixture(t);
  const id='data.sql.duckdb';
  const registry=rt.registry;
  const tool={name:id,description:'Temporary provider',parameters:{type:'object'},output:{schema:{type:'number'}}};
  const ref=registry.get(id);
  assert.equal(ref.binding,'reference');
  registry.syncHost([tool]);
  const live=registry.get(id);
  assert.equal(live.binding,'native');
  assert.equal(live.state.authorized,null);
  registry.syncHost([tool]);
  assert.equal(registry.get(id),live);
  registry.syncHost([{...tool,description:'Changed'}]);
  assert.notEqual(registry.get(id).version,live.version);
  registry.syncHost([]);
  assert.equal(registry.get(id),ref);
  assert.equal(ref.state.installed,false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import { defineTool } from '@deepseek-ai/dsh-tools';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import * as plugin from '../../src/index.js';

async function setup(t, options = {}, config = {}) {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await mountAgentLoopTestDependencies(ctx, options);
  await ctx.plugin(SkillRegistry);
  const pluginFiber = ctx.plugin(plugin, config);
  await pluginFiber;
  const h = await mountAgentLoopTestHarness(ctx);
  const a = await h.create('gih-agent-a');
  const b = await h.create('gih-agent-b');
  let seq = 0;
  async function call(agent, name, args = {}, toolStep = ToolStep.capture(ctx.tools, agent)) {
    const out = await ctx.tools.execute({ agent, toolStep,
      signal: AbortSignal.timeout(5000),
      calls: [{ type: 'tool-call', name, arguments: JSON.stringify(args), id: 'test-' + (++seq) }] });
    return out.results[0].result;
  }
  async function value(...args) {
    const result = await call(...args);
    assert.equal(result.isError, false, JSON.stringify(result.error));
    assert.deepEqual(JSON.parse(result.content[0].text), result.value);
    return result.value;
  }
  return { ctx, a, b, call, value, pluginFiber };
}

test('Official Cordis + DSH native root registers schemas, validates input and unloads', async t => {
  const { ctx, a, call, value, pluginFiber } = await setup(t);
  assert.equal(ctx.tools.getAll(a).length, 9);
  assert.equal((await ctx.skills.list()).filter(s => s.name.startsWith('gih-')).length, 10);
  assert.equal((await call(a, 'cap_inspect')).isError, true);
  const caps = await value(a, 'cap_discover', { query: 'duckdb' });
  assert.ok(caps.capabilities.some(c => c.id === 'data.sql.duckdb' && !c.state.installed));
  const skipped = await value(a, 'org_manage', { action: 'activate_tools', params: { ids: ['data.sql.duckdb'] } });
  assert.equal(skipped.ok, false);
  assert.deepEqual(skipped.activated, []);
  await pluginFiber.dispose();
  assert.equal(ctx.tools.getAll(a).length, 0);
  assert.equal((await ctx.skills.list()).length, 0);
});

const ids = ['gih_tokenize', 'gih_word_stats'];
const activate = { action: 'activate_tools', params: { ids } };
const recipe = { kind: 'composite_tool', name: 'gih_user_stats', purpose: 'word counts', steps: [
  { tool: ids[0], inputKey: 'input', outputKey: 'tok' },
  { tool: ids[1], fromKey: 'tok', inputKey: 'input', outputKey: 'counts' },
] };
const input = { input: { text: 'Open world open capabilities' } };

test('Two real Agents: ToolStep visibility, independent memory, decisions, composite and revocation', async t => {
  const { ctx, a, b, call, value } = await setup(t);
  const old = ToolStep.capture(ctx.tools, a);
  const snap = (await value(a, 'org_manage', { action: 'snapshot' })).snapshot;
  assert.deepEqual((await value(a, 'org_manage', activate)).activated, ids);
  assert.equal((await call(a, ids[0], input, old)).isError, true);
  assert.equal((await call(b, ids[0], input)).isError, true);
  assert.deepEqual((await value(a, ids[0], input)).words, ['open','world','open','capabilities']);
  const built = await value(a, 'cap_create', recipe);
  assert.equal(built.ok, true, built.error);
  const out = await value(a, recipe.name, input);
  assert.deepEqual(out.outputs.counts, { total: 4, unique: 3 });
  assert.equal((await call(b, recipe.name, input)).isError, true);
  await value(a, 'ctx_manage', { action:'mem_set', params:{key:'secret',value:'test-only'} });
  assert.equal((await value(b, 'ctx_manage', {action:'mem_get',params:{key:'secret'}})).found, false);
  const trace = (await value(a, 'cap_inspect', {id:recipe.name,depth:'learning'})).recent_factual_traces.at(-1);
  assert.equal(trace.ok, true);
  assert.equal(trace.observed_result, 'completed');
  const captured = ToolStep.capture(ctx.tools, a);
  await value(a, 'org_manage', {action:'rollback_topology',params:{snapshot_id:snap.snapshot_id}});
  assert.equal((await call(a, recipe.name, input, captured)).isError, true);
  assert.equal(ctx.tools.get(recipe.name, a), undefined);
});

test('The current DSH host is authoritative, preflight never dispatches, and withdrawal is reflected', async t => {
  const { ctx, a, value } = await setup(t);
  let calls = 0;
  const dispose = ctx.tools.register(defineTool({
    name: 'fixture_count', description:'Count fixture', parameters:{ q:{type:'string',required:true} },
    output:{ schema:{type:'number'}, render:(_a,n)=>[{type:'text',text:String(n)}] },
    async execute(){ return ++calls; },
  }));
  const id = 'fixture_count';
  const packet = await value(a, 'cap_inspect', {id,depth:'learning'});
  assert.equal(packet.capability.binding,'native');
  assert.equal(packet.capability.state.authorized,null);
  assert.deepEqual(packet.capability.authoritative_contract.interface.inputs.required, ['q']);
  assert.equal((await value(a,'cap_dry_run',{id, args:{}})).ok,false);
  const preview = await value(a,'cap_dry_run',{id, args:{q:'abc'}});
  assert.equal(preview.ok,true);
  assert.equal(preview.executed,false);
  assert.equal(calls,0);
  assert.equal(await value(a,id,{q:'abc'}), 1);
  dispose();
  assert.equal((await value(a,'cap_inspect',{id})).found,false);
});

test('Failed operations stay failures and cannot supply another Agent with evidence', async t => {
  const {a,b,value,call} = await setup(t);
  const blocked = await value(a,'cap_create',{kind:'ephemeral_script',name:'no_execution',code:'return 42'});
  assert.equal(blocked.ok,false);
  const view = await value(a,'cap_inspect',{id:'cap_create',depth:'learning'});
  const trace = view.recent_factual_traces.at(-1);
  assert.equal(trace.ok,false);
  const evidence = {taskContext:'case',capabilityId:'cap_create',actionDescription:'attempt',observedResultDescription:'disabled',interpretationDescription:'fixture',traceIds:[trace.trace_id]};
  assert.equal((await value(a,'exp_record',evidence)).interpretation.status,'unverified_hypothesis');
  assert.equal((await call(b,'exp_record',evidence)).isError,true);
  assert.equal((await value(b,'exp_query')).totalMatched,0);
  assert.equal((await call(a,'exp_record',{...evidence,capabilityId:'cap_inspect'})).isError,true);
});

import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';

test('Production AgentLoop consumes catalog context, learns, activates, invokes and receives the result (scripted provider)', {timeout:12000}, async t => {
  const {ctx, a, b} = await setup(t);
  const seen = [];
  const script = [['cap_discover',{query:'gih_tokenize',installedOnly:true}],
    ['cap_inspect',{id:ids[0],depth:'learning'}],['org_manage',activate],[ids[0], input]];
  class Offline extends LlmAdapter {
    async *stream(opts) {
      const index = seen.length;
      seen.push({messages:opts.messages,tools:opts.tools?.map(tool=>tool.name)});
      const action = script[index];
      const block = action ? {type:'tool-call',id:'flow-'+index,name:action[0],arguments:JSON.stringify(action[1])} : {type:'text', text:'done'};
      yield {type:'block-start',index:0,blockType:block.type};
      yield {type:'block-end',index:0,block};
      yield {type:'finish',reason:{kind:action?'tool-calls':'stop'}};
    }
  }
  ctx.llm.registerAdapter(['offline'],new Offline());
  for (const agent of [a,b]) {
    agent.model.select({provider:'offline',model:'fixture'});
    agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'test'}]}));
    await agent.whenIdle();
  }
  assert.equal(seen.length,6);
  for (const i of [0,5]) assert.equal(seen[i].messages.filter(m=>m.source?.kind==='gih-dsh').length,1);
  assert.equal(seen[2].tools.includes(ids[0]),false);
  assert.equal(seen[3].tools.includes(ids[0]),true);
  assert.equal(seen[5].tools.includes(ids[0]),false);
  assert.match(JSON.stringify(seen[4].messages),/capabilities/);
  const results = seen[4].messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content[0].text));
  assert.equal(results[0].capabilities[0].id,ids[0]);
  assert.ok(results[1].capability.authoritative_contract.interface.inputs.properties.input);
  assert.deepEqual(results.at(-1).words,['open','world','open','capabilities']);
});

test('Knowledge IDs resolve their sources, costs and advisory capability links', async t => {
  const {a, value} = await setup(t);
  const res = await value(a, 'org_knowledge_query', {id:'independent-verification'});
  assert.equal(res.entries.length,1);
  const entry = res.entries[0];
  assert.ok(entry.references.length && entry.failures.length && entry.when_not_to_use.length);
  assert.ok(entry.related.length && entry.related.every(i=>i.binding==='reference' && !i.installed));
  assert.equal(entry.evidence_grade_source,'author_assessment');
  const neighbor = entry.related_graph[0].target;
  assert.equal((await value(a,'org_knowledge_query',{id:neighbor})).entries[0].id,neighbor);
});

test('No hidden policy changes to other plugins and no cross-Agent budget use', async t => {
  const {a,b,ctx,call,value,pluginFiber} = await setup(t);
  await pluginFiber.dispose();
  await ctx.plugin(plugin, {maxSteps:1});
  ctx.tools.register(defineTool({
    name:'unrelated',description:'local only',parameters:{},
    output:{schema:{type:'boolean'},render:()=>[{type:'text',text:'true'}]}, async execute(){return true},
  }));
  assert.equal((await value(a,'org_manage',{action:'status'})).ok,true);
  assert.equal((await call(a,'org_manage',{action:'status'})).isError,true);
  assert.equal((await value(b,'org_manage',{action:'status'})).ok,true);
  assert.equal(await value(a,'unrelated'),true);
});

test('Partial disable, stale composite and invalid payloads cannot silently run', async t => {
  const {a,call,value} = await setup(t);
  const unavailable = await value(a,'cap_create',recipe);
  assert.equal(unavailable.ok,false);
  await value(a,'org_manage',activate);
  assert.equal((await value(a,'cap_create',recipe)).ok,true);
  await value(a,'org_manage',{action:'deactivate_tools',params:{ids:[ids[0]]}});
  assert.equal((await call(a,recipe.name,input)).isError,true);
  assert.equal((await value(a,'org_manage',{action:'activate_tools',params:{ids:'x'}})).ok,false);
});

test('Nested input validation matches the advertised optional-tool contract',async t=>{
  const {a,value,call}=await setup(t);
  await value(a,'org_manage',activate);
  for (const [id, bad] of [[ids[0],{input:{}}],[ids[1],{input:{words:['ok',5]}}]]) {
    const checked=await value(a,'cap_dry_run',{id,args:bad});
    assert.equal(checked.ok,false);
    assert.equal(checked.executed,false);
    assert.equal((await call(a,id,bad)).isError,true);
  }
  assert.equal((await value(a,'cap_dry_run',{id:ids[0],args:input})).ok,true);
  assert.equal((await call(a,'cap_create',{name:'no_kind'})).isError,true);
});

test('Minimal bootstrap: three fixed entries, discoverable helpers and reversible per-Agent enrollment',async t=>{
  const {ctx,a,b,value,call}=await setup(t,{},{minimalBootstrap:true,registerSkills:false});
  const initial=['cap_discover','cap_inspect','org_manage'];
  const names=agent=>ctx.tools.getAll(agent).map(d=>d.name).sort();
  assert.deepEqual(names(a),initial);
  assert.equal((await ctx.skills.list()).length,0);
  const list=await value(a,'cap_discover',{kind:'gih-meta',installedOnly:true,limit:9});
  const browse=await value(a,'cap_discover',{kind:'gih-meta',limit:9});
  assert.deepEqual(browse.capabilities,list.capabilities);
  const hidden=list.capabilities.filter(c=>c.binding==='deferred');
  assert.equal(hidden.length,6);
  const old=ToolStep.capture(ctx.tools,a);
  const action=hidden.find(c=>c.id==='org_knowledge_query').next;
  assert.equal(action.tool,'org_manage');
  await value(a,action.tool,{action:action.action,params:action.params});
  const id='org_knowledge_query';
  assert.equal((await call(a,id,{query:'验证'},old)).isError,true);
  assert.ok((await value(a,id,{id:'independent-verification'})).entries.length>0);
  assert.deepEqual(names(b),initial);
  const before=ToolStep.capture(ctx.tools,a);
  await value(a,'org_manage',{action:'deactivate_tools',params:{ids:[id]}});
  assert.equal((await call(a,id,{query:'验证'},before)).isError,true);
  assert.deepEqual(names(a),initial);
  await value(a,'org_manage',{action:'activate_tools',params:{ids:['cap_create',...ids]}});
  assert.equal((await value(a,'cap_create',recipe)).ok,true);
  assert.equal((await value(a,recipe.name,input)).outputs.counts.unique,3);
  assert.deepEqual(names(b),initial);
});

test('RC2 / count is independent of the window', async t => {
  const {a,value}=await setup(t)
  const find=limit=>value(a,'cap_discover',{limit})
  const one=await find(1), many=await find(500)
  assert.equal(one.capabilities.length,1)
  assert.ok(many.capabilities.length>1)
  assert.equal(one.totalMatched,many.totalMatched)
  assert.equal(one.hasMore,true)
})

test('RC2 / reject provably incompatible ports before registration', async t => {
  const {ctx,a,value}=await setup(t)
  await value(a,'org_manage',activate)
  const bad=structuredClone(recipe)
  bad.steps[1].tool=ids[0]
  const result=await value(a,'cap_create',bad)
  assert.equal(result.ok,false)
  assert.equal(result.code,'INCOMPATIBLE_PORT')
  assert.equal(result.stepIndex,1)
  assert.equal(result.executed,false)
  assert.equal(ctx.tools.get(bad.name,a),undefined)
  const status=await value(a,'org_manage',{action:'status'})
  assert.ok(!status.activeTools.includes(bad.name))
  const view=await value(a,'cap_inspect',{id:'cap_create',depth:'learning'})
  const trace=view.recent_factual_traces.at(-1)
  assert.equal(trace.ok,false)
  assert.equal(trace.code,'INCOMPATIBLE_PORT')
  assert.equal(trace.stepIndex,1)
})

test('RC2 / final result only', async t => {
  const {a,value}=await setup(t)
  await value(a,'org_manage',activate)
  await value(a,'cap_create',recipe)
  const out=await value(a,recipe.name,{input:{text:'HI '.repeat(5000)}})
  assert.deepEqual(out.outputs,{counts:{total:5000,unique:1}})
  assert.ok(Buffer.byteLength(JSON.stringify(out))<1024)
})

test('RC2 / a composition advertises the actual external input', async t => {
  const {a,value}=await setup(t)
  await value(a,'org_manage',activate)
  await value(a,'cap_create',recipe)
  const check=args=>value(a,'cap_dry_run',{id:recipe.name,args})
  assert.equal((await check(input)).ok,true)
  const invalid=await check({input:{words:['wrong']}})
  assert.equal(invalid.executed,false)
  assert.equal(invalid.ok,false)
})

test('Single starts read-only, opt-in management is per-agent and per-step; shed closes it',async t=>{
  const {ctx,a,b,value,call}=await setup(t,{},{bootstrapMode:'single'});
  const names=agent=>ctx.tools.getAll(agent).map(d=>d.name);
  assert.deepEqual(names(a),['cap_discover']);
  assert.equal((await ctx.skills.list()).length,0);
  const result=await value(a,'cap_discover',{query:ids[0]});
  const next=result.capabilities[0].next;
  assert.equal(next.tool,'cap_discover');
  assert.equal(result.manager,'closed');
  const step=ToolStep.capture(ctx.tools,a);
  const req=await value(a,next.tool,next.args);
  assert.equal(req.manager,'pending_next_step');
  assert.equal((await call(a,'org_manage',activate,step)).isError,true);
  assert.deepEqual(names(b),['cap_discover']);
  assert.equal((await value(a,'org_manage',activate)).ok,true);
  assert.deepEqual((await value(a,ids[0],input)).words,['open','world','open','capabilities']);
  await value(a,'org_manage',{action:'shed'});
  assert.deepEqual(names(a),['cap_discover']);
});

test('Plan application starts no agents. Duplicate IDs fail without pending nodes',async t=>{
  const {a,value}=await setup(t);
  const org=(action,params)=>value(a,'org_manage',{action,params});
  const add=async nodes=>{
    const {draft}=await org('sketch_org',{nodes});
    return org('activate_org',{draftId:draft.id});
  };
  assert.equal((await add([{id:'X'},{id:'X'}])).ok,false);
  assert.equal((await org('status',{})).nodeCount,0);
  const res=await add([{id:'X',kind:'subagent'}]);
  assert.equal(res.state,'plan_applied');
  assert.equal(res.executed,false);
  assert.equal(res.agentsStarted,0);
});

test('Downscale is monotone, atomic, scoped and applies to further activation and rollback',async t=>{
  const {a,b,value}=await setup(t);
  const org=(action,params={})=>value(a,'org_manage',{action,params});
  await value(a,'org_manage',activate);
  const {snapshot}=await org('snapshot');
  assert.equal((await org('downscale_budget',{maxActiveTools:0,maxContextTokens:-1})).ok,false);
  assert.equal((await org('status')).activeTools.length,2);
  await org('downscale_budget',{maxActiveTools:1});
  assert.equal((await org('downscale_budget',{maxActiveTools:2})).ok,false);
  assert.equal((await org('rollback_topology',{snapshot_id:snapshot.snapshot_id})).ok,false);
  assert.equal((await value(a,'org_manage',activate)).ok,false);
  assert.equal((await org('status')).activeTools.length,1);
  assert.equal((await value(b,'org_manage',activate)).ok,true);
});

test('Layer discovery in Chinese, forward and reverse lookups, bounded form pagination',async t=>{
  const {ctx,a,value}=await setup(t);
  const knowledge=params=>value(a,'org_knowledge_query',params);
  assert.ok(ctx.tools.get('org_knowledge_query',a).parameters.properties.layer);
  const r=await knowledge({query:'同行评审',layer:'form',limit:1,includeBody:true});
  assert.equal(r.results[0].id,'form_blinded_peer_review');
  const detail=await knowledge({id:r.results[0].id});
  assert.ok(detail.dshOperations.some(op=>op.route==='org_manage:run_graph'));
  assert.ok(detail.dshOperations.every(op=>op.binding));
  const anti=await knowledge({query:'工具过载',layer:'antipattern'});
  assert.equal(anti.results[0].id,'ap_tool_overload');
  const hints=await knowledge({query:'同行评审'});
  assert.ok(hints.layeredSuggestions.some(entry=>entry.id==='form_blinded_peer_review'));
  const op=await knowledge({id:'dsh_op_subagent_spawn'});
  assert.equal(op.dshOperation.binding,'host_unverified');
  const page=await value(a,'org_manage',{action:'filter_forms',params:{}});
  assert.equal(page.returned,6);
  assert.ok(page.count>100);
  assert.equal(page.nextOffset,6);
  assert.ok(Buffer.byteLength(JSON.stringify(page))<8192);
});

test('Working memory TTL and conflict options propagate through the agent boundary',async t=>{
  const {a,value}=await setup(t);
  const mem=(action,params)=>value(a,'ctx_manage',{action,params});
  await mem('mem_set',{key:'k',value:1,ttlMs:60000});
  assert.ok((await mem('mem_get',{key:'k'})).expiresAt);
  assert.equal((await mem('mem_set',{key:'k',value:2,detectConflicts:true})).conflictRecorded,true);
  const {conflicts}=await mem('conflicts',{});
  assert.equal(conflicts.length,1);
  await mem('resolve_conflict',{conflictId:conflicts[0].conflictId});
  assert.equal((await mem('conflicts',{})).count,0);
  assert.equal((await mem('mem_set',{key:'k',value:3,ttlMs:-3})).ok,false);
  assert.equal((await mem('mem_get',{key:'k'})).value,2);
});

test('CSV parser keeps quoted line breaks, whitespace and identifiers; rejects silent row corruption',async t=>{
  const {a,value,call}=await setup(t);
  const id='gih_csv_parse';
  await value(a,'org_manage',{action:'activate_tools',params:{ids:[id]}});
  const result=await value(a,id,{input:{text:'\uFEFFcode,notes,cost\r\n001,"Hi\n""there"", ok ",25\r\n9007199254740993,X,3'}});
  assert.deepEqual(result.rows[0],{code:'001',notes:'Hi\n"there", ok ',cost:25});
  assert.equal(result.rows[1].code,'9007199254740993');
  assert.equal((await value(a,id,{input:{text:'x\n21',inferNumbers:false}})).rows[0].x,'21');
  for (const text of ['x,x\n1,2','x,y\n1','x\n"a','x\n"a"b','x\n1,2']) {
    assert.equal((await call(a,id,{input:{text}})).isError,true);
  }
});

test('Native graph reads CSV, branches, filters, reduces and checks a result; cannot use inactive, foreign or withdrawn members',async t=>{
  const {a,b,value,call,ctx}=await setup(t);
  const id='gih_csv_parse';
  const graph={op:'serial',steps:[
    {op:'call',capability:id},
    {op:'verify',assert:{path:'sum',op:'eq',value:183},step:{
      op:'parallel',branches:[
        {id:'sum',step:{op:'aggregate',source:'$prev.rows',field:'score',reducer:'sum'}},
        {id:'high',step:{op:'serial',steps:[
          {op:'filter',source:'$prev.rows',when:{path:'score',op:'gte',value:90}},
          {op:'aggregate',reducer:'count'}
        ]}},
      ]
    }},
    {op:'branch',when:{path:'verified',op:'truthy'},then:{op:'project',fields:{total:'value.sum',top:'value.high'}},else:{op:'project',fields:{error:'verified'}}}
  ]};
  const params={graph,input:{text:'id,notes,score\n001,"line1\nline2",95\n002,"ok",88'}};
  const action={action:'run_graph',params};
  const run=agent=>value(agent,'org_manage',action);
  assert.equal((await run(a)).code,'UNAVAILABLE_MEMBER');
  const prior=ToolStep.capture(ctx.tools,a);
  await value(a,'org_manage',{action:'activate_tools',params:{ids:[id]}});
  assert.equal((await value(a,'org_manage',action,prior)).code,'UNAVAILABLE_MEMBER');
  assert.equal((await value(a,'org_manage',{...action,action:'check_graph'})).executed,false);
  const out=await run(a);
  assert.equal(out.ok,true,JSON.stringify(out));
  assert.deepEqual(out.value,{total:183,top:1});
  assert.equal((await run(b)).ok,false);
  const bad=structuredClone(action);
  bad.params.graph.steps[1].assert.value=184;
  assert.equal((await value(a,'org_manage',bad)).code,'VERIFICATION_FAILED');
  for (const op of [{op:'call',capability:'ctx_manage'},{op:'retry'},{op:'verify',step:graph.steps[0]}]) {
    const invalid=await value(a,'org_manage',{action:'run_graph',params:{graph:op}});
    assert.equal(invalid.ok,false);
    assert.equal(invalid.executed,false);
  }
  const old=ToolStep.capture(ctx.tools,a);
  await value(a,'org_manage',{action:'deactivate_tools',params:{ids:[id]}});
  assert.equal((await value(a,'org_manage',action,old)).ok,false);
});

test('A passed preflight records no execution of the target and cannot verify an experience',async t=>{
  const {a,value}=await setup(t);
  await value(a,'cap_dry_run',{id:ids[0],args:input});
  const trace=(await value(a,'cap_inspect',{id:'cap_dry_run',depth:'learning'})).recent_factual_traces.at(-1);
  assert.equal(trace.executed,false);
});

test('Single entry can fetch and replay the example from its own learning packet', async t=>{
  const {a,value}=await setup(t,{},{bootstrapMode:'single'});
  const discovery=await value(a,'cap_discover',{query:'cap_inspect',installedOnly:true,openManager:true});
  assert.equal(discovery.manager,'pending_next_step');
  const manage=(action,params)=>value(a,'org_manage',{action,params});
  await manage('activate_tools',{ids:['cap_inspect']});
  const packet=await value(a,'cap_inspect',{id:'org_manage',depth:'learning'});
  const {examples,graphGuide}=packet.capability.learning;
  assert.match(graphGuide.use,/check_graph/);
  const example=examples.find(x=>x.action==='check_graph');
  const load=examples.find(x=>x.action==='activate_tools');
  assert.equal((await manage(example.action,example.params)).code,'UNAVAILABLE_MEMBER');
  assert.equal((await manage(load.action,load.params)).ok,true);
  const preview=await manage(example.action,example.params);
  assert.equal(preview.ok,true);
  assert.equal(preview.executed,false);
  assert.equal((await manage('run_graph',example.params)).value,90);
});

test('Each built-in local provider can be discovered, inspected, preflighted and called through DSH', async t => {
  const { optionalTools } = await import('../../src/local-tools.js');
  const { a, value } = await setup(t);
  const listed = await value(a, 'cap_discover', { installedOnly: true, kind: 'local-tool', limit: 32 });
  const names = listed.capabilities.map(c => c.id);
  assert.deepEqual(names.sort(), optionalTools.map(t => t.name).sort());
  assert.ok(names.length >= 12);
  const enabled = await value(a, 'org_manage', { action: 'activate_tools', params: { ids: names } });
  assert.deepEqual([...enabled.activated].sort(), names);
  for (const id of names) {
    const { capability } = await value(a, 'cap_inspect', { id, depth: 'learning' });
    assert.ok(capability.learning.examples.length, id);
    for (const args of capability.learning.examples) {
      const check = await value(a, 'cap_dry_run', { id, args });
      assert.equal(check.executed, false);
      assert.equal(check.ok, true, id + ' ' + JSON.stringify(check.errors));
      await value(a, id, args);
    }
  }
});

test('JSON query supports dynamic filter keys, projection, sorting and positive limits', async t => {
  const { a, value, call } = await setup(t);
  const id = 'gih_json_query';
  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: [id] } });
  const input = {
    rows: [{ team: 'A', n: 2 }, { team: 'B', n: 3 }, { team: 'A', n: 1 }],
    where: { team: 'A' }, select: ['n'], sortBy: 'n', order: 'desc', limit: 1,
  };
  assert.deepEqual(await value(a, id, { input }), { count: 1, rows: [{ n: 2 }] });
  for (const bad of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { where: [] }, { typo: true }]) {
    const args = { input: { ...input, ...bad } };
    assert.equal((await value(a, 'cap_dry_run', { id, args })).ok, false);
    assert.equal((await call(a, id, args)).isError, true);
  }
  assert.equal((await value(a, 'org_manage', { action: 'status' })).frozenTools.includes(id), true);
});

test('Schema inference accepts all JSON shapes in preview and execution but requires input.sample', async t => {
  const { a, value, call } = await setup(t);
  const id = 'gih_schema_infer';
  await value(a, 'org_manage', { action: 'activate_tools', params: { ids: [id] } });
  for (const sample of [{ id: 1, tags: ['a'] }, [1, 2], [], null, true, 'x', 1, 1.5]) {
    const args = { input: { sample } };
    assert.equal((await value(a, 'cap_dry_run', { id, args })).ok, true);
    assert.ok((await value(a, id, args)).schema);
  }
  for (const args of [{}, { input: {} }, { input: { sample: 0, extra: 1 } }]) {
    assert.equal((await value(a, 'cap_dry_run', { id, args })).ok, false);
    assert.equal((await call(a, id, args)).isError, true);
  }
});

test('Single-entry discovery surfaces Chinese tool descriptions without activating anything', async t => {
  const { a, value, ctx } = await setup(t, {}, { bootstrapMode: 'single', registerSkills: false });
  for (const [query, id] of [
    ['同行评审', 'org_knowledge_query'], ['独立评审', 'org_knowledge_query'], ['平均数', 'gih_math_stats'],
    ['核对总分', 'gih_math_stats'], ['把摄氏度转成华氏度', 'gih_unit_convert'],
    ['表格', 'gih_csv_parse'], ['解析表格', 'gih_csv_parse'], ['统计词频', 'gih_word_stats'], ['筛选', 'gih_json_query'],
    ['比较两份文档的差异', 'gih_text_diff'], ['gih_csv_parse', 'gih_csv_parse'],
  ]) {
    for (const installedOnly of [false, true]) {
      const page = await value(a, 'cap_discover', { query, installedOnly, limit: 3 });
      assert.equal(page.manager, 'closed');
      assert.ok(page.capabilities.some(c => c.id === id), query + ' -> ' + page.capabilities.map(c => c.id));
    }
  }
  const refs = await value(a, 'cap_discover', { query: 'duckdb' });
  assert.ok(refs.capabilities.some(c => c.id === 'data.sql.duckdb' && c.binding === 'reference'));
  assert.deepEqual(ctx.tools.getAll(a).map(tool => tool.name), ['cap_discover']);
});

test('Proactive hints inject tail-placed guidance once per user turn and re-engage on Turn 2', { timeout: 10000 }, async t => {
  const { ctx, a } = await setup(t, {}, { enableProactiveHints: true, registerSkills: false });
  const seen = [];
  class TwoTurn extends LlmAdapter {
    async *stream(opts) {
      const idx = seen.length;
      seen.push(opts.messages);
      const block = idx === 0
        ? { type: 'tool-call', id: 'proactive-1', name: 'cap_discover', arguments: JSON.stringify({ installedOnly: true, limit: 3 }) }
        : { type: 'text', text: 'done' };
      yield { type: 'block-start', index: 0, blockType: block.type };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: idx === 0 ? 'tool-calls' : 'stop' } };
    }
  }
  ctx.llm.registerAdapter(['proactive-offline'], new TwoTurn());
  a.model.select({ provider: 'proactive-offline', model: 'fixture' });
  a.followup(createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: '在当前目录用 HTML/CSS/SVG 写一个单文件 index.html，画一只鹈鹕骑自行车。' }],
  }));
  await a.whenIdle();
  assert.equal(seen.length, 2);
  const gihStep1 = seen[0].filter(m => m.source?.kind === 'gih-dsh');
  const gihStep2 = seen[1].filter(m => m.source?.kind === 'gih-dsh');
  assert.equal(gihStep1.length, 1);
  assert.equal(seen[0].at(-1).source?.kind, 'gih-dsh', 'proactive hint must be appended at the tail for recency');
  assert.match(gihStep1[0].content[0].text, /【GIH 执行指引】/);
  assert.match(gihStep1[0].content[0].text, /cap_discover/);
  assert.match(gihStep1[0].content[0].text, /org_knowledge_query/);
  assert.equal(gihStep2.length, 1, 'same user turn must not duplicate proactive hint on step 2');

  a.followup(createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: '再帮我排查并修复这段 CSV 汇总脚本的统计偏差。' }],
  }));
  await a.whenIdle();
  assert.equal(seen.length, 3);
  assert.equal(seen[2].at(-1).source?.kind, 'gih-dsh', 'turn 2 must append a fresh tail-placed hint');
  assert.match(seen[2].at(-1).content[0].text, /local-tool/);
  assert.match(seen[2].at(-1).content[0].text, /交叉验证/);
});

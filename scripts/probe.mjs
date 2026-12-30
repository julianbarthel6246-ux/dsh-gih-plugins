// Run from a source directory with npm ci completed. Uses official test fixtures only.
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const req=createRequire(resolve('package.json'));
const load=id=>import(pathToFileURL(req.resolve(id)));
const {Context}=await load('@deepseek-ai/cordis');
const {ToolStep}=await load('@deepseek-ai/dsh-tools/pipeline');
const {mountAgentLoopTestDependencies,mountAgentLoopTestHarness}=await load('@deepseek-ai/dsh-agent-loop-testkit');
const plugin=await load('./src/index.js');
const report={version:req('./package.json').version,modes:{}};
for(const mode of ['off','single','dual','minimal','full']) {
 const ctx=new Context();
 try {
  await mountAgentLoopTestDependencies(ctx);
  await ctx.plugin(plugin,{bootstrapMode:mode,registerSkills:false});
  const h=await mountAgentLoopTestHarness(ctx);
  const a=await h.create('probe');
  const defs=()=>ctx.tools.getAll(a);
  let count=0;
  const call=async (name,args)=>{
    const step=ToolStep.capture(ctx.tools,a);
    const batch=await ctx.tools.execute({agent:a,toolStep:step,signal:AbortSignal.timeout(5000),calls:[{type:'tool-call',name,arguments:JSON.stringify(args),id:'probe-'+ ++count}]});
    const r=batch.results[0].result;
    return r.isError?{isError:true,error:r.error?.message}:r.value;
  };
  const current=report.modes[mode]={startup:defs().map(d=>d.name),bytes:Buffer.byteLength(JSON.stringify(defs().map(({name,description,parameters})=>({name,description,parameters}))))};
  if(mode==='off')continue;
  const discovery=await call('cap_discover',{query:'gih_tokenize',installedOnly:true,...(mode==='single'?{openManager:true}:{})});
  current.next=discovery.capabilities?.[0]?.next;
  current.managerAvailable=!!ctx.tools.get('org_manage',a);
  if(mode!=='full')continue;
  const org=(action,params)=>call('org_manage',{action,params});
  const q=params=>call('org_knowledge_query',params);
  const activate=(...ids)=>org('activate_tools',{ids});
  report.layerDeclared=!!ctx.tools.get('org_knowledge_query',a).parameters.properties.layer;
  const hits=await q({layer:'form',query:'同行评审',includeBody:true});
  report.formQuery=hits.error??(hits.results??hits.entries??[]).map(r=>r.id);
  report.filterBytes=Buffer.byteLength(JSON.stringify(await org('filter_forms',{})));
  const d=await org('sketch_org',{nodes:[{id:'reader',kind:'subagent'}]});
  report.plan=await org('activate_org',{draftId:d.draft.id});
  const mem=(action,params)=>call('ctx_manage',{action,params});
  await mem('mem_set',{key:'n',value:1,ttlMs:300000});
  report.ttl=!!(await mem('mem_get',{key:'n'})).expiresAt;
  await activate('gih_csv_parse');
  const csv=await call('gih_csv_parse',{input:{text:'code,notes\n001,"Hi\nthere"\n'}});
  report.csv=csv;
  await org('downscale_budget',{maxActiveTools:1});
  report.addAfterDownscale=(await activate('gih_tokenize')).activated;
  report.active=(await org('status',{})).activeTools;
  await org('shed',{});
  report.afterShed=defs().map(d=>d.name);
 } finally{await ctx.fiber.dispose()}
}
const rt=plugin.createGihRuntime(null);
try {
 const attempt=await rt.algebra.execute({op:'verify',step:{op:'project',fields:{n:'n'}}},{n:1});
 report.noEvidenceVerify={ok:attempt.ok,verified:attempt.value?.verified,code:attempt.code};
} finally{rt.dispose()}
console.log(JSON.stringify(report,null,2));

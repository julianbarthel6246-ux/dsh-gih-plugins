/**
 * Small acyclic subset of the SDK algebra. The model supplies data, never a
 * callback. Resolve every call against the same Native ToolStep as org_manage.
 */
import { CapabilityAlgebraExecutor, verifyAlgebraGraph } from './capability-algebra.js';

const keys = {
  call:['capability','pinnedVersion','pinnedContractHash'],
  serial:['steps'], parallel:['branches'], branch:['when','then','else'],
  filter:['source','when'], aggregate:['source','reducer','field'],
  project:['fields'], verify:['step','assert'],
};
const fail = (code, path) => { throw Object.assign(new Error(code),{code, path}); };
const record = x => x && typeof x==='object' && !Array.isArray(x);
const isPath = x => typeof x==='string' && x.length>0 && x.length<=120;
const size = x => Buffer.byteLength(JSON.stringify(x),'utf8');

function predicate(p, path) {
  if (!record(p) || Object.keys(p).some(k=>!['path','op','value'].includes(k)) ||
      !['eq','neq','gt','gte','lt','lte','exists','truthy'].includes(p.op) ||
      (p.path!==undefined && !isPath(p.path)) ||
      (!['exists','truthy'].includes(p.op) && !['string','number','boolean'].includes(typeof p.value)) ||
      (typeof p.value==='string' && p.value.startsWith('$'))) fail('INVALID_PREDICATE',path);
}

function checkShape(root, registry, exec) {
  let nodes=0;
  function walk(node, path, depth) {
    if (++nodes>24 || depth>8) fail('GRAPH_LIMIT',path);
    if (!record(node) || typeof node.op!=='string' || !Object.hasOwn(keys,node.op)) fail('UNSUPPORTED_OP',path);
    if (Object.keys(node).some(k=>k!=='op' && !keys[node.op].includes(k))) fail('UNKNOWN_GRAPH_FIELD',path);
    if ('source' in node && !/^\$prev(?:\.[^\s]+)?$/.test(node.source)) fail('INVALID_SOURCE',path);
    const visit=(child,field)=>walk(child,path+'.'+field,depth+1);
    switch (node.op) {
      case 'call': {
        if (typeof node.capability!=='string') fail('INVALID_TOOL',path);
        const cap=registry.get(node.capability);
        if (!cap || cap.binding!=='optional' || cap.side_effects!=='compute-only' ||
            !cap.state.visible || !cap.state.installed || !cap.state.enabled || cap.state.authorized!==true ||
            (exec?.declaredInCurrentStep && !exec.declaredInCurrentStep.has(node.capability))) {
          fail('UNAVAILABLE_MEMBER',path);
        }
        break;
      }
      case 'serial':
        if (!Array.isArray(node.steps)||!node.steps.length) fail('EMPTY_SEQUENCE',path);
        node.steps.forEach((s,i)=>visit(s,'steps.'+i));
        break;
      case 'parallel': {
        if (!Array.isArray(node.branches)||node.branches.length<2||node.branches.length>4) fail('BRANCH_LIMIT',path);
        const ids=new Set();
        for (const [i,b] of node.branches.entries()) {
          if (!record(b) || !isPath(b.id) || ids.has(b.id) || Object.keys(b).some(k=>!['id','step'].includes(k))) fail('BRANCH_ID',path);
          ids.add(b.id);
          visit(b.step,'branches.'+i+'.step');
        }
        break;
      }
      case 'branch':
        predicate(node.when,path);
        visit(node.then,'then');
        visit(node.else,'else');
        break;
      case 'filter': predicate(node.when,path); break;
      case 'aggregate':
        if (!['count','sum','min','max'].includes(node.reducer) || ('field' in node && !isPath(node.field))) fail('INVALID_REDUCTION',path);
        break;
      case 'project': {
        const paths=record(node.fields)?Object.values(node.fields):[];
        if (!paths.length||paths.length>8||!paths.every(isPath)) fail('INVALID_PROJECTION',path);
        break;
      }
      case 'verify':
        predicate(node.assert,path);
        visit(node.step,'step');
        // A failing assertion must stop the whole graph, even in a nested branch.
        node.failOnUnverified=true;
        break;
    }
  }
  walk(root,'graph',1);
  return nodes;
}

export async function runGraph(org,params,exec,preview=false) {
  let running=false;
  try {
    if (!record(params) || !record(params.graph) || !record(params.input??{}) || size(params)>65536) fail('INVALID_GRAPH_INPUT','params');
    const graph=structuredClone(params.graph);
    const nodes=checkShape(graph,org.registry,exec);
    const options={allowedPermissions:new Set(['sandbox.compute'])};
    const verified=verifyAlgebraGraph(graph,org.registry,options);
    if (!verified.ok) fail(verified.errors[0]?.code??'GRAPH_INVALID','graph');
    if (preview) return {ok:true,executed:false,nodes,check:'structure_and_availability_only',
      members:Object.keys(verified.pinnedContracts),graphHash:verified.graphHash};
    if (!exec?.agent || !exec.toolStep || exec.parent) fail('NATIVE_ROOT_REQUIRED','org_manage');
    const executor=new CapabilityAlgebraExecutor({
      registry:org.registry,maxSteps:24,
      invoker:(id,args)=>org.hostExecutor(id,args,exec),
    });
    executor.checkIntermediate=value=>{
      if (value===undefined || size(value)>65536) fail('INTERMEDIATE_LIMIT','graph');
      if (record(value) && Object.values(value).includes(undefined)) fail('MISSING_PROJECTION','graph');
    };
    running=true;
    const result=await executor.execute(graph,params.input??{},{...options,signal:exec.signal});
    if (!result.ok) return {ok:false,executed:true,stage:'graph',code:result.code,steps:result.stepsExecuted};
    const reply={ok:true,executed:true,steps:result.stepsExecuted,value:result.value};
    if (size(reply)>Math.min(65536,org.factory.maxCompositeOutputBytes)) fail('OUTPUT_LIMIT','graph');
    return reply;
  } catch(e) {
    return {ok:false,executed:running,stage:'graph',code:e.path?e.code:'INVALID_GRAPH',fieldPath:e.path??'graph'};
  }
}

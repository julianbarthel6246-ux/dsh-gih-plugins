import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CapabilityAlgebraExecutor} from '../../src/capability-algebra.js';
import {parseCsv} from '../../src/csv.js';

const graphEngine = () => new CapabilityAlgebraExecutor({registry:new Map()});

test('An untested value cannot acquire a successful verification', async () => {
  const result=await graphEngine().execute({op:'verify',step:{op:'project',fields:{n:'n'}}},{n:1});
  assert.equal(result.ok,false);
  assert.equal(result.code,'MISSING_VERIFICATION');
});

test('Reject bad numeric inputs and overflow instead of skipping a record', async () => {
  const engine=graphEngine();
  for (const input of [[{}, {n:1}], [{n:'2'}], [{n:1e308},{n:1e308}]]) {
    const result=await engine.execute({op:'aggregate',field:'n',reducer:'sum'},input);
    assert.equal(result.ok,false);
  }
});

test('A checkpoint from a different graph cannot seed a new task', async () => {
  const engine=graphEngine();
  const cp={op:'checkpoint',id:'prior'};
  assert.equal((await engine.execute(cp,{n:2})).ok,true);
  const attempt=await engine.execute({op:'project',fields:{x:'n'}},{n:99},{resumeCheckpointId:'prior'});
  assert.equal(attempt.code,'CHECKPOINT_MISMATCH');
});

test('Recheck actual contract before a second invocation, even without user pins', async () => {
  const cap={id:'reader',version:'1',contract_hash:'before',permissions:[],state:{installed:true,enabled:true,authorized:true}};
  let called=0;
  const engine=new CapabilityAlgebraExecutor({registry:new Map([['reader',cap]]),
    invoker:async()=>{called++;cap.contract_hash='after';return {n:2}}});
  const call={op:'call',capability:'reader'};
  const result=await engine.execute({op:'serial',steps:[call,{...call}]});
  assert.equal(result.code,'CONTRACT_HASH_DRIFT');
  assert.equal(called,1);
});

test('CSV can preserve all text, including escaped quotes, padding and multi-line cells',()=>{
  const parsed=parseCsv('\ufeffcode,note,score\r\n001," a ""b""\r\nc ",95\r\n',',',false);
  assert.equal(parsed.rowCount,1);
  assert.deepEqual({...parsed.rows[0]},{code:'001',note:' a "b"\r\nc ',score:'95'});
  for (const bad of ['code,code\n1,2','code,note\n1','field\n"a','field\n1,2']) assert.throws(()=>parseCsv(bad));
});

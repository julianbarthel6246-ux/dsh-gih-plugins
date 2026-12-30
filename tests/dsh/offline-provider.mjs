// Test-only deterministic provider, used in an isolated headless profile.
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
export const inject = ['llm'];
export const name = 'gih-offline-check';
export function apply(ctx) {
  const createArgs = {
    kind: 'composite_tool',
    name: 'gih_user_counts',
    purpose: 'Count words',
    steps: [
      { tool: 'gih_tokenize', inputKey: 'input', outputKey: 'a' },
      { tool: 'gih_word_stats', inputKey: 'input', fromKey: 'a', outputKey: 'b' },
    ],
  };

  ctx.llm.registerAdapter(['gih-offline'], new class extends LlmAdapter {
    async *stream(opts) {
      // Some profiles also ask for a session title. It must not consume a scripted Agent step.
      if (!opts.tools?.length) {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'GIH_OFF' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }

      const has = (t) => opts.tools.some((x) => x.name === t);
      const toolMsgs = opts.messages.filter((m) => m.role === 'tool');
      const step = toolMsgs.length;
      const last = toolMsgs.at(-1)?.content[0]?.text ?? '';

      // Dual mode starts with only cap_discover + org_manage (no cap_inspect initially).
      const isDualStart = !has('cap_inspect') && !has('cap_create') && step === 1;
      const single=toolMsgs[0]?.content?.[0]?.text?.includes('"manager":"pending_next_step"');
      let next = null;

      if (step === 0) {
        next = ['cap_discover', { query: 'gih_tokenize', installedOnly: true, ...(!has('org_manage')?{openManager:true}:{}) }];
      } else if (isDualStart) {
        next = [
          'org_manage',
          { action: 'activate_tools', params: { ids: ['cap_inspect', 'cap_create', 'gih_tokenize', 'gih_word_stats'] } },
        ];
      } else if (step === 1) {
        next = ['cap_inspect', { id: 'gih_tokenize', depth: 'learning' }];
      } else if (step === 2 && !has('gih_tokenize')) {
        const ids = ['gih_tokenize', 'gih_word_stats', ...(has('cap_create') ? [] : ['cap_create'])];
        next = ['org_manage', { action: 'activate_tools', params: { ids } }];
      } else if (step === 2 && has('cap_inspect') && has('gih_tokenize')) {
        // Dual mode step 2: now inspect gih_tokenize after activating it in step 1
        next = ['cap_inspect', { id: 'gih_tokenize', depth: 'learning' }];
      } else if (step === 3) {
        next = ['cap_create', createArgs];
      } else if (step === 4) {
        next = ['gih_user_counts', { input: { text: 'Open world open capabilities' } }];
      } else if (single && step===5) {
        next=['org_manage',{action:'activate_tools',params:{ids:['gih_csv_parse','org_knowledge_query']}}];
      } else if (single && step===6) {
        next=['org_knowledge_query',{layer:'form',query:'同行评审',includeBody:true,limit:1}];
      } else if (single && step===7) {
        next=['org_manage',{action:'run_graph',params:{
          input:{text:'code,note,score\n001,"a\nb",95\n002,b,88'},
          graph:{op:'serial',steps:[
            {op:'call',capability:'gih_csv_parse'},
            {op:'verify',assert:{op:'eq',path:'sum',value:183},step:{op:'parallel',branches:[
              {id:'sum',step:{op:'aggregate',source:'$prev.rows',field:'score',reducer:'sum'}},
              {id:'high',step:{op:'serial',steps:[
                {op:'filter',source:'$prev.rows',when:{path:'score',op:'gte',value:90}},
                {op:'aggregate',reducer:'count'},
              ]}},
            ]}},
          ]},
        }}];
      }

      const csvPassed=single && step===8 && /"sum":183/.test(last) && /"high":1/.test(last) && /"verified":true/.test(last);
      const passed = step === 5 && /"unique":3/.test(last) && /"total":4/.test(last);
      const block =
        next && has(next[0])
          ? { type: 'tool-call', name: next[0], id: 'gih-test-' + step, arguments: JSON.stringify(next[1]) }
          : { type: 'text', text: !has('cap_discover') && !has('org_manage') && !has('cap_create') ? 'GIH_OFF' : csvPassed ? 'GIH_CSV 183/1' : passed ? 'GIH_OK 4/3' : 'GIH_FAILED step ' + step + ' ' + (next?.[0] ?? '') + ' ' + last.slice(0, 160) };

      yield { type: 'block-start', index: 0, blockType: block.type };
      yield { type: 'block-end', index: 0, block };
      yield { type: 'finish', reason: { kind: block.type === 'tool-call' ? 'tool-calls' : 'stop' } };
    }
  }());
}

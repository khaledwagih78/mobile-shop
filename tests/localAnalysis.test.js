import { describe,it,expect,vi } from 'vitest';
import local from '../electron/localAnalysis.cjs';
const { rankLocalAnalysis } = local;
const tags = { models:[{ name:'qwen3:4b',digest:'359d7dd4bcdaabcdef',details:{format:'gguf'} }] };
const data = { topic:'profit',facts:[{code:'profit',direction:'down'},{code:'cost',direction:'up'}] };
const response = obj=>new Response(JSON.stringify(obj));
const result = priorities=>response({message:{content:JSON.stringify({priorities})}});

describe('optional local AI',()=>{
  it('sends only vetted codes to a fixed loopback endpoint and returns only permitted IDs',async()=>{
    const fetch = vi.fn().mockResolvedValueOnce(response(tags)).mockResolvedValueOnce(result(['cost','profit']));
    expect(await rankLocalAnalysis({...data, name:'private', url:'https://untrusted.invalid', facts:[
      {code:'profit',direction:'down',cost:8765432, customer:'secret-name'},
      {code:'cost',direction:'up',phone:'secret-phone'},
    ]},fetch)).toEqual({status:'ok',priorities:['cost','profit']});
    expect(fetch.mock.calls.map(c=>c[0])).toEqual(['http://127.0.0.1:11434/api/tags','http://127.0.0.1:11434/api/chat']);
    expect(fetch.mock.calls.every(c=>c[1].redirect==='error')).toBe(true);
    const config = JSON.parse(fetch.mock.calls[1][1].body);
    expect(config.model).toBe('qwen3:4b');
    expect(JSON.parse(config.messages[1].content)).toEqual(data);
    expect(JSON.stringify(config)).not.toMatch(/secret|8765432|untrusted/);
  });
  it('rejects arbitrary prompts and duplicate rows without fetching',async()=>{
    const fetch=vi.fn();
    expect(await rankLocalAnalysis({topic:'other',prompt:'anything'},fetch)).toEqual({status:'invalid'});
    expect(await rankLocalAnalysis({...data,facts:[data.facts[0],data.facts[0]]},fetch)).toEqual({status:'invalid'});
    expect(fetch).not.toHaveBeenCalled();
  });
  it('does not use a cloud alias, even with the same name, and never downloads a model',async()=>{
    const fetch=vi.fn().mockResolvedValue(response({models:[{name:'qwen3:4b',digest:'different',details:{format:'remote'}}]}));
    expect(await rankLocalAnalysis(data,fetch)).toEqual({status:'model_not_ready'});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('drops invented facts, duplicate IDs and unavailability without failing reports',async()=>{
    for (const ids of [['bogus'],['cost','cost']]) {
      const fetch=vi.fn().mockResolvedValueOnce(response(tags)).mockResolvedValueOnce(result(ids));
      expect(await rankLocalAnalysis(data,fetch)).toEqual({status:'bad_reply'});
    }
    expect(await rankLocalAnalysis(data,vi.fn().mockRejectedValue(new Error('closed')))).toEqual({status:'unavailable'});
  });
});

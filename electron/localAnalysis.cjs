// Server-side boundary for optional, local-only prioritization. No raw prompt,
// credentials, amounts, record IDs or customer names cross this IPC surface.
const BASE = 'http://127.0.0.1:11434';
const MODEL = 'qwen3:4b';
const MODEL_DIGEST_PREFIX = '359d7dd4bcda';
const CODES = new Set(['sales','profit','cost','orders','returns','margin','reorder','missing_cost']);
const DIRECTIONS = new Set(['up','down','flat','attention']);
const TOPICS = new Set(['overview','profit','stock']);

function validate(input) {
  if (!input || !TOPICS.has(input.topic) || !Array.isArray(input.facts) ||
      input.facts.length < 1 || input.facts.length > CODES.size) return null;
  const seen = new Set();
  const facts = [];
  for (const f of input.facts) {
    if (!f || !CODES.has(f.code) || !DIRECTIONS.has(f.direction) || seen.has(f.code)) return null;
    seen.add(f.code);
    facts.push({code:f.code,direction:f.direction});
  }
  return { topic:input.topic, facts };
}
async function readJson(response, limit = 65536) {
  if (!response.body || typeof response.body.getReader !== 'function') throw new Error('missing body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) { await reader.cancel(); throw new Error('oversized reply'); }
      text += decoder.decode(value,{stream:true});
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally { reader.releaseLock(); }
}
async function rankLocalAnalysis(input, fetcher = globalThis.fetch) {
  const clean = validate(input);
  if (!clean) return { status:'invalid' };
  let tags;
  try {
    const response = await fetcher(BASE+'/api/tags',{ redirect:'error', signal:AbortSignal.timeout(2500) });
    if (!response.ok) return {status:'unavailable'};
    tags = await readJson(response);
  } catch { return {status:'unavailable'}; }
  const ready = Array.isArray(tags?.models) && tags.models.some(m =>
    (m.model === MODEL || m.name === MODEL) && m.details?.format === 'gguf' &&
    typeof m.digest === 'string' && m.digest.startsWith(MODEL_DIGEST_PREFIX));
  if (!ready) return { status:'model_not_ready' };

  const ids = clean.facts.map(f=>f.code);
  try {
    const response = await fetcher(BASE+'/api/chat',{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(45000),
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({
        model:MODEL, stream:false, think:false, keep_alive:0,
        format:{type:'object',additionalProperties:false,required:['priorities'],properties:{
          priorities:{type:'array',minItems:1,maxItems:Math.min(3,ids.length),items:{type:'string',enum:ids}},
        }},
        messages:[
          {role:'system',content:'Rank the operational facts by relevance to the selected topic. Choose 1 to 3 IDs only. Use the given codes. Do not generate prose or calculations. Missing cost can make profit incomplete.'},
          {role:'user',content:JSON.stringify(clean)},
        ],
        options:{temperature:0,num_ctx:1024,num_predict:100},
      }),
    });
    if (!response.ok) return {status:'unavailable'};
    const modelOutput = await readJson(response);
    const p = JSON.parse(modelOutput.message.content).priorities;
    if (!Array.isArray(p) || !p.length || p.length > 3 || new Set(p).size !== p.length || p.some(id => !ids.includes(id))) {
      return {status:'bad_reply'};
    }
    return {status:'ok',priorities:p};
  } catch (err) { return {status:err.name === 'TimeoutError' ? 'timeout':'bad_reply'}; }
}
module.exports = { rankLocalAnalysis };

'use strict';
const { randomBytes } = require('node:crypto');
const { readFileSync, writeFileSync, lstatSync, openSync, fstatSync, closeSync, ftruncateSync, constants } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: sleep } = require('node:timers/promises');
const valid = (s,n=200) => typeof s === 'string' && s.length > 0 && s.length <= n && !/[\x00-\x1f\x7f]/.test(s);
function privateJson(file) {
  if (!path.isAbsolute(file)) throw Error('Private file path must be absolute');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.size > 65536) throw Error('Private file unavailable');
  return JSON.parse(readFileSync(file,'utf8'));
}
function updateState(file, value) {
  const before = lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || (before.mode & 0o077) !== 0) throw Error('Private state unavailable');
  const fd = openSync(file, constants.O_WRONLY | (constants.O_NOFOLLOW || 0));
  try {
    const current = fstatSync(fd);
    if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino || (current.mode & 0o077) !== 0) throw Error('Private state unavailable');
    ftruncateSync(fd,0); writeFileSync(fd,JSON.stringify(value));
  } finally { closeSync(fd); }
}
function transport(config, fetcher = fetch) {
  const url = new URL(config.origin);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(url.hostname))) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('Invalid Fleet origin');
  if (!valid(config.clientId,256) || !valid(config.clientSecret,512)) throw Error('Service identity is required');
  return async (route, body, proof, signal) => {
    if (!/^\/api\/(?:pairing\/(?:start|[a-f0-9-]{36}\/claim)|paired\/[a-f0-9-]{36}\/(?:poll|result|events))$/i.test(route)) throw Error('Invalid route');
    const headers = {'content-type':'application/json','CF-Access-Client-Id':config.clientId,'CF-Access-Client-Secret':config.clientSecret};
    if (proof) headers.authorization = 'Bearer '+proof;
    let response;try { const timeout=AbortSignal.timeout(12000);response=await fetcher(new URL(route,url), {method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout}); } catch(error) { if(signal?.aborted)throw error;const failure=Error('Fleet transport unavailable');failure.retryable=error instanceof TypeError || error?.name==='TimeoutError';throw failure; }
    if (!response.ok) {const failure=Error('Fleet request denied or unavailable');failure.status=response.status;failure.retryable=response.status===408||response.status===429||response.status>=500;throw failure;}
    let text;try{text=await response.text();}catch(error){if(signal?.aborted)throw error;const failure=Error('Fleet transport unavailable');failure.retryable=error instanceof TypeError || error?.name==='TimeoutError';throw failure;}
    if (Buffer.byteLength(text)>65536) throw Error('Fleet response too large');
    return text ? JSON.parse(text) : {};
  };
}
async function execute(binding, request, provider) {
  if (!request || !valid(request.id,64) || request.sessionId !== binding.sessionId || request.generation !== binding.generation) throw Error('Stale binding');
  const snapshot = await provider.snapshot(binding.sessionId, binding.generation);
  if (!snapshot || snapshot.sessionId !== binding.sessionId || snapshot.generation !== binding.generation) throw Error('Stale session');
  if (request.op === 'progress') return {sessionId:binding.sessionId,generation:binding.generation,state:snapshot.state,canFollowUp:binding.grant === 'followup' && snapshot.state === 'running' && snapshot.canFollowUp === true && typeof provider.acceptIfGeneration === 'function', ...(valid(snapshot.summary,1000) ? {summary:snapshot.summary} : {})};
  if (request.op !== 'followup' || binding.grant !== 'followup' || snapshot.state !== 'running' || snapshot.canFollowUp !== true || typeof provider.acceptIfGeneration !== 'function' || !valid(request.message,2000) || /\b(?:approv(?:e|es|ed|ing|al|als)|authori[sz](?:e|es|ed|ing|ation)|force[\s-]*push)\b|(?:^|\s)--force(?:-with-lease)?\b/i.test(request.message) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(request.idempotencyKey)) throw Error('Follow-up denied');
  // Provider must atomically recheck generation, run state, grant and durable idempotency.
  const result = await provider.acceptIfGeneration({sessionId:binding.sessionId,expectedGeneration:binding.generation,message:request.message,idempotencyKey:request.idempotencyKey});
  if (!result || !['accepted','replayed'].includes(result.kind) || result.sessionId !== binding.sessionId || result.generation !== binding.generation || result.idempotencyKey !== request.idempotencyKey || !valid(result.requestId,256)) throw Error('Follow-up rejected');
  if (result.response !== undefined && !valid(result.response,500)) throw Error('Invalid provider response');
  return {sessionId:binding.sessionId,generation:binding.generation,idempotencyKey:request.idempotencyKey,requestId:result.requestId,...(typeof result.response === 'string' ? {response:result.response} : {})};
}
async function main(args = process.argv.slice(2)) {
  const [action, configPath] = args;
  const config = privateJson(configPath);
  const request = transport(config);
  if (!path.isAbsolute(config.stateFile) || !path.isAbsolute(config.providerModule)) throw Error('Absolute local paths are required');
  if (action === 'enroll') {
    const proof = randomBytes(32).toString('base64url');
    const initial = await request('/api/pairing/start',{displayName:config.displayName,sessionId:config.sessionId,generation:config.generation,proof});
    if (!/^[a-f0-9-]{36}$/i.test(initial.id) || !valid(initial.code,64)) throw Error('Invalid pairing response');
    writeFileSync(config.stateFile,JSON.stringify({id:initial.id,proof,sessionId:config.sessionId,generation:config.generation}),{mode:0o600,flag:'wx'});
    console.log('Pairing code: '+initial.code);
    return;
  }
  const state = privateJson(config.stateFile);
  const route = '/api/pairing/'+state.id+'/claim';
  if (action === 'claim') {
    const binding = await request(route,{proof:state.proof});
    if (binding.id !== state.id || binding.sessionId !== state.sessionId || binding.generation !== state.generation || !['read','followup'].includes(binding.grant)) throw Error('Invalid binding');
    updateState(config.stateFile,{...state,grant:binding.grant});
    console.log('Pairing claimed.'); return;
  }
  if (action !== 'run' || !['read','followup'].includes(state.grant)) throw Error('Use enroll, claim or run');
  const provider = await import(pathToFileURL(config.providerModule).href);
  if (typeof provider.snapshot !== 'function') throw Error('Provider snapshot unavailable');
  await runAgent(request, state, provider);
}
async function runAgent(request, state, provider, signal) {
  const binding = {sessionId:state.sessionId,generation:state.generation};
  const seen = new Set();
  let cursor;
  const send=async(route,body)=>{let transient=false;for(let attempt=0;attempt<6;attempt++){if(signal?.aborted)return undefined;try{return await request(route,body,state.proof,signal);}catch(error){if(signal?.aborted)return undefined;const retryable=error?.retryable===true || error instanceof TypeError || error?.status===408 || error?.status===429 || error?.status>=500;if(!retryable){if(transient && route.endsWith('/result'))throw Error('Result acknowledgement unavailable; outcome unknown');throw error;}transient=true;if(attempt===5)throw Error(route.endsWith('/result')?'Result acknowledgement unavailable; outcome unknown':'Fleet transport unavailable');try{await sleep(Math.min(2000,100*2**attempt),undefined,{signal});}catch(error){if(signal?.aborted)return undefined;throw error;}}}};
  while (!signal?.aborted) {
    if (typeof provider.events === 'function') {
      const batch = await provider.events(state.sessionId,state.generation,cursor);
      if (signal?.aborted) break;
      if (!batch || !Array.isArray(batch.events) || batch.events.length > 20 || !valid(batch.cursor,256)) throw Error('Invalid event batch');
      for (const event of batch.events) {
        if (signal?.aborted) break;
        if (!event || Object.keys(event).sort().join(',') !== 'id,kind,occurredAt' || !valid(event.id,128) || !['started','progress','completed','failed','blocked'].includes(event.kind) || !valid(event.occurredAt,40)) throw Error('Invalid event');
        await send('/api/paired/'+state.id+'/events',{...binding,id:event.id,kind:event.kind,occurredAt:event.occurredAt});
      }
      if (signal?.aborted) break;
      cursor=batch.cursor;
    }
    if (signal?.aborted) break;
    const response = await send('/api/paired/'+state.id+'/poll',binding);
    if(signal?.aborted)break;
    if(!response || typeof response!=='object')throw Error('Invalid poll response');
    const item = response.request;
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      const result = await execute(state,item,provider);
      await send('/api/paired/'+state.id+'/result',{...binding,requestId:item.id,result});
      if (seen.size > 1000) seen.delete(seen.values().next().value);
    }
    try { await sleep(500,undefined,{signal}); } catch(error) { if(signal?.aborted)break;throw error; }
  }
}
function createClient(config, fetcher) {
  const request = transport(config, fetcher);
  return {
    async enroll(details) { const proof = randomBytes(32).toString('base64url'); const result = await request('/api/pairing/start', {...details, proof}); if (!result || !valid(result.id,64) || !valid(result.code,128) || !valid(result.expiresAt,40)) throw Error('Invalid pairing response'); return {...result, proof, sessionId:details.sessionId, generation:details.generation}; },
    async claim(binding) { const result = await request('/api/pairing/'+binding.id+'/claim', {proof:binding.proof}); if (result.id !== binding.id || result.sessionId !== binding.sessionId || result.generation !== binding.generation || !['read','followup'].includes(result.grant)) throw Error('Invalid binding'); return {...result,proof:binding.proof}; },
    request, run: (binding, provider, signal) => runAgent(request, binding, provider, signal),
  };
}
// Turn-level labels only; a trusted source must assign durable event identities.
function projectProviderEvents(provider, stdout) {
  if (!['claude','codex'].includes(provider)) throw Error('Invalid provider');
  const result = [];
  const add = kind => { if (result.length < 32 && result[result.length-1] !== kind) result.push(kind); };
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (!row || typeof row !== 'object') continue;
    if (provider === 'claude') {
      if (row.type === 'system' && row.subtype === 'init') add('started');
      else if (row.type === 'assistant') add('progress');
      else if (row.type === 'result') add(row.subtype === 'success' && row.is_error !== true ? 'completed' : 'failed');
    } else {
      if (row.type === 'turn.started') add('started');
      else if (row.type === 'item.completed') add('progress');
      else if (row.type === 'turn.completed') add('completed');
      else if (row.type === 'turn.failed' || row.type === 'error') add('failed');
    }
  }
  return result;
}
module.exports = { transport, execute, createClient, runAgent, main, projectProviderEvents };

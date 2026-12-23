'use strict';
const {randomBytes, randomUUID} = require('node:crypto');
const {setTimeout:sleep} = require('node:timers/promises');

function origin(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw Error('A trusted HTTPS Fleet origin is required');
  return u;
}
function client(base, fetcher=fetch) {
  const root=origin(base);
  return async (route, body, proof) => {
    if (!/^\/api\/devices\/(?:start|[a-f0-9-]{36}\/(?:poll|claim))$/i.test(route)) throw Error('Invalid device route');
    const headers={'content-type':'application/json'};if(proof)headers.authorization='Bearer '+proof;
    const response=await fetcher(new URL(route,root),{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(12000)});
    if(response.status===429) { const error=Error('Rate limited'); error.retryAfter=Math.min(60,Math.max(1,Number(response.headers.get('retry-after'))||5)); throw error; }
    if(!response.ok) throw Error('Device service unavailable');
    const text=await response.text(); if(Buffer.byteLength(text)>16384) throw Error('Invalid response');
    return JSON.parse(text);
  };
}
async function enroll({base,ownerOrigin,agents,request=client(base),show=console.log,qr=()=>{},wait=sleep,pending,onPending=()=>{}}) {
  if(!Array.isArray(agents) || agents.length<1 || agents.length>10 || new Set(agents.map(a=>a.displayName)).size!==agents.length || agents.some(a=>!['claude','codex'].includes(a.provider) || !/^[a-z][a-z0-9-]{0,31}$/.test(a.displayName))) throw Error('Invalid device details');
  const proof=pending?.proof ?? randomBytes(32).toString('base64url');
  const descriptors=pending?.descriptors ?? agents.map(({provider,displayName})=>({provider,displayName,sessionId:randomUUID(),generation:randomBytes(16).toString('hex')}));
  if(!/^[A-Za-z0-9_-]{43}$/.test(proof)||descriptors.length!==agents.length||descriptors.some((x,i)=>x.provider!==agents[i].provider||x.displayName!==agents[i].displayName))throw Error('Invalid pending device');
  const response=pending?.response ?? await request('/api/devices/start',{proof,bindings:descriptors});
  if(!/^[a-f0-9-]{36}$/i.test(response.id) || !/^[A-Za-z0-9-]{4,128}$/.test(response.code)) throw Error('Invalid enrollment response');
  const verification=new URL(response.verificationUri), root=origin(base), owner=origin(ownerOrigin);
  if(verification.origin!==owner.origin || verification.pathname!=='/device' || verification.searchParams.getAll('code').length!==1 || verification.searchParams.get('code')!==response.code || [...verification.searchParams.keys()].some(x=>x!=='code') || verification.hash || verification.username || verification.password) throw Error('Invalid verification URL');
  const expiry=Date.parse(response.expiresAt); if(!Number.isFinite(expiry) || (!pending && expiry<=Date.now()) || expiry>Date.now()+30*60*1000) throw Error('Invalid expiration');
  // A previously claimed device remains valid after its enrollment code expires.
  // Permit one proof-bound recovery poll; the server rejects expired unclaimed requests.
  const deadline=pending && expiry<=Date.now()?Date.now()+60000:expiry;
  onPending({proof,descriptors,response});
  let interval=Math.min(60,Math.max(1,Number(response.intervalSeconds)||5));
  qr(verification.toString()); show('Open '+verification.toString()); show('Code: '+response.code);
  while(Date.now()<deadline) {
    await wait(interval*1000);
    let status; try { status=await request('/api/devices/'+response.id+'/poll',{},proof); } catch(error) { if(error.retryAfter){interval=error.retryAfter;continue;} throw error; }
    if(status.status==='approved'||status.status==='claimed') {
      const binding=await request('/api/devices/'+response.id+'/claim',{},proof);
      if(binding.id!==response.id || !Array.isArray(binding.bindings) || binding.bindings.length!==descriptors.length) throw Error('Invalid device binding');
      const ids=new Set();
      for(const descriptor of descriptors){const matches=binding.bindings.filter(x=>x.sessionId===descriptor.sessionId);if(matches.length!==1)throw Error('Invalid device binding');const member=matches[0];if(!/^[a-f0-9-]{36}$/i.test(member.id)||ids.has(member.id)||member.provider!==descriptor.provider||member.displayName!==descriptor.displayName||member.generation!==descriptor.generation||!['read','followup'].includes(member.grant))throw Error('Invalid device binding');ids.add(member.id);}
      return {...binding,proof,origin:root.origin,ownerOrigin:owner.origin};
    }
    if(status.status==='revoked'||status.status==='expired'||(status.status==='pending' && expiry<=Date.now())) throw Error('Device request expired or revoked');
    if(status.status!=='pending') throw Error('Invalid device status');
    interval=Math.min(60,Math.max(interval,Number(status.intervalSeconds)||interval));
  }
  throw Error('Device request expired');
}
module.exports={origin,client,enroll};

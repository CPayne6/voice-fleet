'use strict';
const assert = require('node:assert/strict');
const sdk = require(process.argv[2]);
(async()=>{
  assert.deepEqual(sdk.projectProviderEvents('claude',JSON.stringify({type:'result',subtype:'success'})),['completed']);
  assert.deepEqual(sdk.projectProviderEvents('codex',JSON.stringify({type:'turn.failed'})),['failed']);
  const calls=[];const id='00000000-0000-4000-8000-000000000001';const abort=new AbortController();
  const fetcher=async(url,init)=>{const route=new URL(url).pathname,body=JSON.parse(init.body);calls.push({route,body});let value={};if(route.endsWith('/start')) value={id,code:'fixture-code',expiresAt:'2030-01-01T00:00:00Z'};else if(route.endsWith('/claim'))value={id,sessionId:'fixture',generation:'g1',grant:'read'};else if(route.endsWith('/events'))abort.abort();return {ok:true,text:async()=>JSON.stringify(value)};};
  const client=sdk.createClient({origin:'http://127.0.0.1:1',clientId:'fixture',clientSecret:'fixture'},fetcher);
  const started=await client.enroll({displayName:'fixture',sessionId:'fixture',generation:'g1'});
  assert.match(started.proof,/^[A-Za-z0-9_-]{43}$/);const claim=await client.claim(started);assert.equal(claim.grant,'read');
  await client.run({...claim,proof:started.proof},{snapshot:async()=>({sessionId:'fixture',generation:'g1',state:'running',canFollowUp:false}),events:async()=>({events:[{id:'event-1',kind:'started',occurredAt:new Date().toISOString()}],cursor:'1'})},abort.signal);
  assert.ok(calls.some(item=>item.route.endsWith('/events')));console.log('PASS: installed SDK enroll, claim, event forwarding and both projections');
})().catch(error=>{console.error(error);process.exitCode=1});

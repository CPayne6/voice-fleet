'use strict';
// Installed beside a packed SDK in an isolated temporary application directory.
const {createClient}=require('@fleet/agent-sdk');
const alias=process.argv[2], origin=process.argv[3];
let dropped=false, eventUnavailable=false;
const client=createClient({origin,clientId:'fixture-id',clientSecret:'fixture-secret'},async(url,init)=>{
  const headers=new Headers(init.headers);headers.set('Cf-Access-Jwt-Assertion','agent-fixture');
  if(alias==='alpha' && url.pathname.endsWith('/events') && !eventUnavailable){eventUnavailable=true;process.send({type:'event-unavailable'});return new Response('',{status:503});}
  const response=await fetch(url,{...init,headers});
  if(alias==='alpha' && url.pathname.endsWith('/events') && response.ok)process.send({type:'event-retried'});
  if(alias==='alpha' && url.pathname.endsWith('/result')){
    const body=JSON.parse(init.body);
    if(body.result?.idempotencyKey){
      if(!dropped && response.ok){dropped=true;process.send({type:'dropped'});throw new TypeError('simulated lost result acknowledgement');}
      if(dropped && response.ok)process.send({type:'retried'});
    }
  }
  return response;
});
const details={displayName:alias,sessionId:alias+'-session',generation:alias+'-generation'};
(async()=>{
 const pending=await client.enroll(details);process.send({type:'pending',id:pending.id,code:pending.code});
 await new Promise(resolve=>process.once('message',resolve));
 const binding=await client.claim(pending);process.send({type:'claimed'});
 const seen=new Map();
 const provider={
  async events(sessionId,generation,cursor){return cursor ? {events:[],cursor:'done'} : {events:[{id:'fixture-start',kind:'started',occurredAt:new Date().toISOString()}],cursor:'done'};},
  async snapshot(sessionId,generation){return {sessionId,generation,state:'running',canFollowUp:true,summary:alias+' fixture progress'};},
  async acceptIfGeneration(input){
   if(input.sessionId!==details.sessionId||input.expectedGeneration!==details.generation)throw Error('wrong binding');
   if(seen.has(input.idempotencyKey))return seen.get(input.idempotencyKey);
   process.send({type:'accepted',sessionId:input.sessionId,message:input.message});
   const result={kind:'accepted',sessionId:input.sessionId,generation:input.expectedGeneration,idempotencyKey:input.idempotencyKey,requestId:'fixture-receipt',response:alias+' fixture reply'};
   seen.set(input.idempotencyKey,result);return result;
  }
 };
 await client.run(binding,provider);
})().catch(()=>{process.send?.({type:'stopped'});process.exitCode=1;});

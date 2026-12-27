'use strict';
const {randomBytes,randomUUID}=require('node:crypto');
const path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');

// Simulated device on the same ephemeral database. No installed plugin or provider.
async function startDemo(store,brokers,catalog){
  const proof=randomBytes(32).toString('base64url');
  const sessionId=randomUUID(),generation=randomUUID();
  const scope={sessionId,generation};
  const {id,verificationUri}=await store.start({proof,bindings:[{provider:'codex',displayName:'demo-echo',...scope}]});
  if(process.send)process.send({catalog,verificationUri});
  else await require(path.join(catalog,'packages','fleet-connect','dev-browser.cjs')).open(verificationUri,'owner');
  let stopped=false;
  const run=(async()=>{
    while(!stopped){
      const {status}=await store.poll(id,proof);
      if(status==='approved')break;
      if(status!=='pending')return;
      await wait(1000);
    }
    if(stopped)return;
    const {bindings:[binding]}=await store.claim(id,proof);
    const args=[id,binding.id,proof,sessionId,generation];
    while(!stopped){
      const item=await brokers.poll(...args);
      if(item){
        const result=item.op==='progress'?{...scope,state:'running',canFollowUp:true}:
          {...scope,requestId:randomUUID(),idempotencyKey:item.idempotencyKey,
            response:'Demo only. I heard “'+Array.from(item.message).slice(0,180).join('')+'” and took no action.'};
        await brokers.result(...args,item.id,result);
      }
      await wait(200);
    }
  })().catch(()=>{if(!stopped)console.warn('Demo agent stopped or revoked.')});
  return async()=>{stopped=true;await run};
}
module.exports={startDemo};

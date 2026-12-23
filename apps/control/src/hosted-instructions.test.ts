import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from './database';
import {HostedDevices} from './hosted-devices';
import {HostedBrokers} from './hosted-broker';
import {HostedEvents} from './hosted-events';
import {HostedVoices} from './hosted-voice';
import {createHostedHttp} from './hosted-http';
import {hostedSessionGuidance} from './voice-room';
import {handleTranscript} from '@fleet/voice/dist/commands';
import type {Server} from 'node:http';

test('hosted typed instructions target only the selected claimed owner binding and never replay',async()=>{
 const db=new PGlite();let ownerServer:Server|undefined,deviceServer:Server|undefined;
 try {
  await migrate(sql=>db.exec(sql));const store=new HostedDevices(db,'https://owner.example.invalid'), brokers=new HostedBrokers(store,500);
  const alice={issuer:'issuer',subject:'alice'},bob={issuer:'issuer',subject:'bob'};
  const enroll=async(owner:typeof alice,alias:string,grant:'read'|'followup'='followup')=>{const proof=randomBytes(32).toString('base64url');const item=await store.start({proof,bindings:[{provider:'codex',displayName:alias,sessionId:'session-'+alias,generation:'g-'+alias}]});await store.preview(owner,item.code);await store.approve(owner,item.id,grant);const binding=(await store.claim(item.id,proof)).bindings[0];return {proof,item,binding};};
  const alpha=await enroll(alice,'alpha'),beta=await enroll(alice,'beta'),read=await enroll(alice,'reader','read');
  const apps=createHostedHttp(store,async token=>{if(token==='alice')return alice;if(token==='bob')return bob;throw Error('denied');},'https://owner.example.invalid',brokers);
  ownerServer=apps.owner.listen(0,'127.0.0.1');deviceServer=apps.device.listen(0,'127.0.0.1');await Promise.all([ownerServer,deviceServer].map(s=>new Promise<void>(r=>s!.once('listening',r))));
  const base=`http://127.0.0.1:${(ownerServer.address() as {port:number}).port}`;
  const deviceBase=`http://127.0.0.1:${(deviceServer.address() as {port:number}).port}`;
  const url=(entry:typeof alpha,operation:string)=>`/api/devices/${entry.item.id}/bindings/${entry.binding.id}/${operation}`;
  const send=(entry:typeof alpha,body:object,identity='alice')=>fetch(base+url(entry,'instructions'),{method:'POST',headers:{'content-type':'application/json',origin:'https://owner.example.invalid','cf-access-jwt-assertion':identity},body:JSON.stringify(body)});
  const input=(entry:typeof alpha,requestId:string)=>({sessionId:entry.binding.sessionId,generation:entry.binding.generation,instruction:'Check the login form',requestId});
  const authorize=(entry:typeof alpha,proof=entry.proof)=>fetch(deviceBase+`/api/devices/${entry.item.id}/bindings/${entry.binding.id}/authorize`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${proof}`},body:JSON.stringify({sessionId:entry.binding.sessionId,generation:entry.binding.generation})});
  assert.equal((await authorize(alpha,beta.proof)).status,401);
  assert.deepEqual(await (await authorize(alpha)).json(),{sessionId:alpha.binding.sessionId,generation:alpha.binding.generation,grant:'followup'});
  assert.equal((await send(alpha,input(alpha,'foreign'),'bob')).status,409);
  assert.equal((await send(read,input(read,'readonly'))).status,409);
  assert.equal((await send(alpha,{...input(alpha,'stale'),generation:'wrong'})).status,409);
  const pending=send(alpha,input(alpha,'first'));let operation=await brokers.poll(alpha.item.id,alpha.binding.id,alpha.proof,alpha.binding.sessionId,alpha.binding.generation);
  for(let n=0;!operation&&n<50;n++){await new Promise(r=>setTimeout(r,10));operation=await brokers.poll(alpha.item.id,alpha.binding.id,alpha.proof,alpha.binding.sessionId,alpha.binding.generation);}
  assert.ok(operation);assert.equal(operation.op,'followup');assert.equal(await brokers.poll(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation),null);
  await brokers.result(alpha.item.id,alpha.binding.id,alpha.proof,alpha.binding.sessionId,alpha.binding.generation,operation.id,{sessionId:alpha.binding.sessionId,generation:alpha.binding.generation,idempotencyKey:'first',requestId:'receipt'});
  const accepted=await pending;assert.equal(accepted.status,200);assert.deepEqual(await accepted.json(),{sessionId:alpha.binding.sessionId,generation:alpha.binding.generation,requestId:'first',status:'accepted'});
  assert.equal((await send(alpha,input(alpha,'first'))).status,409);
  assert.equal((await new HostedDevices(db,'https://owner.example.invalid').reserveInstruction(alice,alpha.item.id,alpha.binding.id,alpha.binding.sessionId,alpha.binding.generation,'first')),false);
  const statusPromise=fetch(base+url(beta,'status')+'?'+new URLSearchParams({sessionId:beta.binding.sessionId,generation:beta.binding.generation}),{headers:{'cf-access-jwt-assertion':'alice'}});
  let progress=await brokers.poll(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation);for(let n=0;!progress&&n<50;n++){await new Promise(r=>setTimeout(r,10));progress=await brokers.poll(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation);}assert.ok(progress);assert.equal(progress.op,'progress');
  await brokers.result(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation,progress.id,{sessionId:beta.binding.sessionId,generation:beta.binding.generation,state:'completed',canFollowUp:true,summary:'Fixture result'});
  const status=await statusPromise;assert.equal(status.status,200);assert.equal((await status.json() as any).summary,'Fixture result');
  const correction=send(beta,{...input(beta,'correction'),instruction:'Correct the beta layout'});
  let betaOperation=await brokers.poll(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation);for(let n=0;!betaOperation&&n<50;n++){await new Promise(r=>setTimeout(r,10));betaOperation=await brokers.poll(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation);}
  assert.ok(betaOperation);assert.equal(betaOperation.message,'Correct the beta layout');assert.equal(await brokers.poll(alpha.item.id,alpha.binding.id,alpha.proof,alpha.binding.sessionId,alpha.binding.generation),null);
  await brokers.result(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation,betaOperation.id,{sessionId:beta.binding.sessionId,generation:beta.binding.generation,idempotencyKey:'correction',requestId:'receipt'});assert.equal((await correction).status,200);
  const late=send(beta,input(beta,'late'));let delayed=await brokers.poll(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation);for(let n=0;!delayed&&n<50;n++){await new Promise(r=>setTimeout(r,10));delayed=await brokers.poll(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation);}assert.ok(delayed);await store.revoke(alice,beta.item.id,beta.binding.id);await assert.rejects(brokers.result(beta.item.id,beta.binding.id,beta.proof,beta.binding.sessionId,beta.binding.generation,delayed.id,{sessionId:beta.binding.sessionId,generation:beta.binding.generation,idempotencyKey:'late',requestId:'receipt'}));assert.notEqual((await late).status,200);
  assert.equal((await send(beta,input(beta,'after-revoke'))).status,409);
  assert.equal((await authorize(beta)).status,401);
 } finally {for(const server of [ownerServer,deviceServer])if(server)await new Promise<void>(r=>server.close(()=>r()));await db.close();}
});

test('hosted voice clarifies duplicate paired aliases without dispatching',async()=>{
 const db=new PGlite();try{await migrate(sql=>db.exec(sql));const store=new HostedDevices(db,'https://owner.example.invalid'),brokers=new HostedBrokers(store,100),owner={issuer:'issuer',subject:'alice'};
  for(const sessionId of ['one','two']){const proof=randomBytes(32).toString('base64url'),item=await store.start({proof,bindings:[{provider:'codex',displayName:'atlas',sessionId,generation:'g'}]});await store.preview(owner,item.code);await store.approve(owner,item.id,'followup');await store.claim(item.id,proof);}
  const voices=new HostedVoices(brokers,new HostedEvents(db));const room=voices.room(owner) as any;
  assert.match(await room.checkExternalSession('paired','atlas'),/ambiguous/i);
  assert.match(await room.steerExternalSession('request','paired','atlas','check tests'),/ambiguous/i);
  const controls={status:async()=>'',queue:async()=>{throw Error('must not queue');},...room.connectorVoiceControls(),...room.sessionVoiceControls()};
  const ask=(text:string)=>handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text})),controls);
  assert.equal(await ask('tell the agent check tests'),hostedSessionGuidance);
  assert.equal(await ask('tell the agent check tests on project atlas'),hostedSessionGuidance);
  assert.equal(await ask('tell project atlas to check tests'),hostedSessionGuidance);
  assert.equal(await ask('tell session atlas to check tests'),hostedSessionGuidance);
  assert.match((await ask('tell session atlas on paired to check tests'))!,/ambiguous/i);
  await voices.close();
 }finally{await db.close();}
});

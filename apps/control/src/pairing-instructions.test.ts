import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from './database';
import {createApp} from './main';
import {PairingStore} from './pairing';
const {execute}=require('../../../examples/paired-agent/agent.cjs');

test('owner instructions target only the claimed grant and return the agent reply',async()=>{
 const before={team:process.env.CF_ACCESS_TEAM,owner:process.env.FLEET_PLUGIN_OWNER_SUB};process.env.CF_ACCESS_TEAM='fixture';process.env.FLEET_PLUGIN_OWNER_SUB='owner';const db=new PGlite();let app:Awaited<ReturnType<typeof createApp>>['app']|undefined;let io:Awaited<ReturnType<typeof createApp>>['io']|undefined;
 try{
  await migrate(sql=>db.exec(sql));const made=await createApp(undefined,async token=>{if(token!=='owner')throw Error('denied');return 'owner';},'disabled',undefined,undefined,db,async token=>{if(token!=='agent')throw Error('denied');});app=made.app;io=made.io;await app.listen(0,'127.0.0.1');const base=await app.getUrl();
  const post=(route:string,body:unknown,identity='owner',origin=base,proof?:string)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json','Cf-Access-Jwt-Assertion':identity,...(origin?{Origin:origin}:{}),...(proof?{Authorization:'Bearer '+proof}:{})},body:JSON.stringify(body)});
  async function pair(alias:string,grant:'read'|'followup') {const proof=randomBytes(32).toString('base64url');const start=await post('/api/pairing/start',{displayName:alias,sessionId:alias+'-session',generation:'gen',proof},'agent');assert.equal(start.status,201);const pending:any=await start.json();assert.equal((await post('/api/pairing/'+pending.id+'/approve',{grant})).status,204);assert.equal((await post('/api/pairing/'+pending.id+'/claim',{proof},'agent')).status,201);return {id:pending.id,proof,sessionId:alias+'-session',generation:'gen',grant};}
  const alpha=await pair('alpha','followup'),beta=await pair('beta','read');const body={sessionId:alpha.sessionId,generation:'gen',instruction:'Remember this note',requestId:'request-1'};
  assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',body,'agent')).status,401);
  assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',body,'owner','https://evil.invalid')).status,403);
  assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',body,'owner','')).status,403);
  assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',{...body,instruction:'  '})).status,400);
  assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',{...body,generation:'wrong'})).status,409);
  assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',{...body,sessionId:'wrong'})).status,409);
  assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',{...body,extra:true})).status,400);
  assert.equal((await post('/api/pairing/'+beta.id+'/instructions',{...body,sessionId:beta.sessionId})).status,409);
  const pending=post('/api/pairing/'+alpha.id+'/instructions',body);let op:any;
  for(let i=0;i<100&&!op;i++){const polled=await post('/api/paired/'+alpha.id+'/poll',{sessionId:alpha.sessionId,generation:'gen'},'agent',base,alpha.proof);op=(await polled.json() as any).request;if(!op)await sleep(10);}
  assert.ok(op);assert.equal(op.message,body.instruction);assert.equal(op.idempotencyKey,body.requestId);
  const provider={snapshot:async()=>({sessionId:alpha.sessionId,generation:'gen',state:'running',canFollowUp:true}),acceptIfGeneration:async(input:any)=>({kind:'accepted',sessionId:alpha.sessionId,generation:'gen',idempotencyKey:input.idempotencyKey,requestId:'agent-receipt',response:'Saved your note locally.'})};
  const result=await execute(alpha,op,provider);assert.equal((await post('/api/paired/'+alpha.id+'/result',{sessionId:alpha.sessionId,generation:'gen',requestId:op.id,result},'agent',base,alpha.proof)).status,201);
  const response=await pending;assert.equal(response.status,200);assert.deepEqual(await response.json(),{sessionId:alpha.sessionId,generation:'gen',requestId:'request-1',reply:'Saved your note locally.'});
  assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',body)).status,409);
  const restarted=new PairingStore(db,'https://fixture.cloudflareaccess.com','owner');assert.equal(await restarted.reserveInstruction(alpha.id,alpha.sessionId,'gen',body.requestId),false);
  (made.broker as any).timeoutMs=150;
  const inFlight=post('/api/pairing/'+alpha.id+'/instructions',{...body,requestId:'request-2'});let revokedOp:any;
  for(let i=0;i<100&&!revokedOp;i++){const polled=await post('/api/paired/'+alpha.id+'/poll',{sessionId:alpha.sessionId,generation:'gen'},'agent',base,alpha.proof);revokedOp=(await polled.json() as any).request;if(!revokedOp)await sleep(2);}
  assert.ok(revokedOp);assert.equal((await post('/api/pairing/'+alpha.id+'/revoke',{})).status,204);
  assert.equal((await post('/api/paired/'+alpha.id+'/result',{sessionId:alpha.sessionId,generation:'gen',requestId:revokedOp.id,result},'agent',base,alpha.proof)).status,401);
  assert.equal((await inFlight).status,504);assert.equal((await post('/api/pairing/'+alpha.id+'/instructions',{...body,requestId:'request-3'})).status,409);
 }finally{await io?.close();await app?.close();await db.close();if(before.team===undefined)delete process.env.CF_ACCESS_TEAM;else process.env.CF_ACCESS_TEAM=before.team;if(before.owner===undefined)delete process.env.FLEET_PLUGIN_OWNER_SUB;else process.env.FLEET_PLUGIN_OWNER_SUB=before.owner;}
});
import {PairedBroker} from './paired-broker';
import {createPairingInstructionController} from './pairing-instructions';

test('late agent replies are rejected after the owner request times out',async()=>{
 const row={id:'00000000-0000-4000-8000-000000000001',displayName:'atlas',sessionId:'session',generation:'g',grant:'followup' as const,status:'claimed',expiresAt:'2099-01-01'};
 const store={list:async()=>[row],reserveInstruction:async()=>true,authorize:async(id:string,proof:string,session:string,generation:string)=>id===row.id&&proof==='proof'&&session==='session'&&generation==='g'?row:null};
 const broker=new PairedBroker(store,40);const Controller=createPairingInstructionController(store as unknown as PairingStore,broker,async()=>{});const controller=new Controller();const req={get:(name:string)=>name==='Origin'?'https://fleet.test':name==='Host'?'fleet.test':undefined,is:()=>true} as never;
 const promise=controller.send(req,row.id,{sessionId:'session',generation:'g',instruction:'remember note',requestId:'late-1'});const rejected=assert.rejects(promise,{status:504});
 let op:any;for(let i=0;i<20&&!op;i++){op=await broker.poll(row.id,'proof','session','g');if(!op)await sleep(1);}assert.ok(op);await rejected;
 await assert.rejects(broker.result(row.id,'proof','session','g',op.id,{sessionId:'session',generation:'g',idempotencyKey:'late-1',requestId:'receipt',response:'too late'}));
});

test('instruction reservation is atomic and owner-scoped across store instances',async()=>{
 const db=new PGlite();try{await migrate(sql=>db.exec(sql));const owner=new PairingStore(db,'issuer','owner'),other=new PairingStore(db,'issuer','other'),proof=randomBytes(32).toString('base64url');const item=await owner.start({displayName:'atlas',sessionId:'session',generation:'g',proof});await owner.approve(item.id,'followup');await owner.claim(item.id,proof);
  assert.equal(await other.reserveInstruction(item.id,'session','g','same'),false);const results=await Promise.all([owner.reserveInstruction(item.id,'session','g','same'),owner.reserveInstruction(item.id,'session','g','same')]);assert.deepEqual(results.sort(),[false,true]);
  assert.equal(await new PairingStore(db,'issuer','owner').reserveInstruction(item.id,'session','g','same'),false);await owner.revoke(item.id);assert.equal(await owner.reserveInstruction(item.id,'session','g','different'),false);
 }finally{await db.close();}
});

test('agent receipt without a real response is not presented as a reply',async()=>{
 const row={id:'00000000-0000-4000-8000-000000000001',displayName:'atlas',sessionId:'session',generation:'g',grant:'followup' as const,status:'claimed',expiresAt:'2099-01-01'};
 const store={list:async()=>[row],reserveInstruction:async()=>true,authorize:async()=>row};const broker=new PairedBroker(store,500);const Controller=createPairingInstructionController(store as unknown as PairingStore,broker,async()=>{});const req={get:(name:string)=>name==='Origin'?'https://fleet.test':name==='Host'?'fleet.test':undefined,is:()=>true} as never;
 const pending=new Controller().send(req,row.id,{sessionId:'session',generation:'g',instruction:'note',requestId:'no-reply'});const rejected=assert.rejects(pending,{status:503});let op:any;for(let i=0;i<50&&!op;i++){op=await broker.poll(row.id,'proof','session','g');if(!op)await sleep(1);}assert.ok(op);
 await broker.result(row.id,'proof','session','g',op.id,{sessionId:'session',generation:'g',idempotencyKey:'no-reply',requestId:'receipt'});await rejected;
});

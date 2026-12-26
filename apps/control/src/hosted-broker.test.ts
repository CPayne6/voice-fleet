import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { HostedDevices, type HostedOwner } from './hosted-devices';
import { HostedBrokers } from './hosted-broker';

test('hosted brokers isolate owners and reauthorize on result delivery',async()=>{
 const db=new PGlite();try{
  await migrate(sql=>db.exec(sql));const store=new HostedDevices(db,'https://owner.example.invalid');const brokers=new HostedBrokers(store);
  const alice={issuer:'issuer',subject:'alice'},bob={issuer:'issuer',subject:'bob'};
  async function enroll(owner:HostedOwner,alias:string){const proof=randomBytes(32).toString('base64url');const item=await store.start({proof,bindings:[{provider:'claude',displayName:alias,sessionId:'session-'+alias,generation:'g'}]});await store.preview(owner,item.code);await store.approve(owner,item.id,'followup');const claim=await store.claim(item.id,proof);return {proof,item,binding:claim.bindings[0]};}
  const a=await enroll(alice,'atlas'),b=await enroll(bob,'web');
  assert.deepEqual((await brokers.namespace(alice).listSessions()).map(x=>x.name),['atlas']);
  assert.deepEqual((await brokers.namespace(bob).listSessions()).map(x=>x.name),['web']);
  const pending=brokers.namespace(alice).inspectProgress(a.binding.id); await new Promise(resolve=>setTimeout(resolve,20));
  await assert.rejects(brokers.poll(a.item.id,a.binding.id,b.proof,a.binding.sessionId,'g'));
  const request=await brokers.poll(a.item.id,a.binding.id,a.proof,a.binding.sessionId,'g'); assert.ok(request);
  await brokers.result(a.item.id,a.binding.id,a.proof,a.binding.sessionId,'g',request!.id,{sessionId:a.binding.sessionId,generation:'g',state:'running',canFollowUp:true});
  assert.equal((await pending).state,'running');
  const next=brokers.namespace(alice).inspectProgress(a.binding.id);await new Promise(resolve=>setTimeout(resolve,20));
  const queued=await brokers.poll(a.item.id,a.binding.id,a.proof,a.binding.sessionId,'g');assert.ok(queued);
  await store.revokeDevice(alice,a.item.id);
  await assert.rejects(brokers.result(a.item.id,a.binding.id,a.proof,a.binding.sessionId,'g',queued!.id,{}));
  await assert.rejects(next);
 }finally{await db.close();}
});

test('online status requires a recent successful poll for the exact owner and current binding',async()=>{
 const db=new PGlite();try{
  await migrate(sql=>db.exec(sql));const store=new HostedDevices(db,'https://owner.example.invalid');let now=1000;
  const brokers=new HostedBrokers(store,10000,()=>now),alice={issuer:'issuer',subject:'alice'},bob={issuer:'issuer',subject:'bob'};
  const proof=randomBytes(32).toString('base64url');
  const request=await store.start({proof,bindings:[{provider:'codex',displayName:'atlas',sessionId:'session',generation:'g'}]});
  await store.preview(alice,request.code);await store.approve(alice,request.id,'followup');
  const approved=(await store.list(alice))[0];assert.equal(brokers.online(alice,approved),false);
  const binding=(await store.claim(request.id,proof)).bindings[0], current=(await store.list(alice))[0];
  await assert.rejects(brokers.poll(request.id,binding.id,randomBytes(32).toString('base64url'),binding.sessionId,binding.generation));
  assert.equal(brokers.online(alice,current),false);
  assert.equal(await brokers.poll(request.id,binding.id,proof,binding.sessionId,binding.generation),null);
  assert.equal(brokers.online(alice,current),true);assert.equal(brokers.online(bob,current),false);
  assert.equal(brokers.online(alice,{...current,generation:'other'}),false);
  assert.equal(brokers.online(alice,{...current,grant:'read'}),false);
  assert.equal(brokers.online(alice,{...current,status:'approved'}),false);
  now+=30000;assert.equal(brokers.online(alice,current),false);
  await brokers.poll(request.id,binding.id,proof,binding.sessionId,binding.generation);
  await store.revoke(alice,request.id,binding.id);
  assert.deepEqual(await store.list(alice),[]);
  await assert.rejects(brokers.poll(request.id,binding.id,proof,binding.sessionId,binding.generation));
 }finally{await db.close();}
});

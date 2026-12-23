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

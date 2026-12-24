import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { PairingStore } from './pairing';
import { PairedEvents } from './paired-events';
import { VoiceRoom } from './voice-room';
import type { JobStore } from './jobs';

test('paired events are owner-scoped, fresh, deduplicated and require active exact binding', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const store=new PairingStore(db,'issuer','owner');
    const owner=new PairedEvents(db,'issuer','owner');
    const foreign=new PairedEvents(db,'issuer','other');
    const proof=randomBytes(32).toString('base64url');
    const item=await store.start({displayName:'atlas',sessionId:'session',generation:'generation',proof});
    await store.approve(item.id,'read'); await store.claim(item.id,proof);
    const event={sessionId:'session',generation:'generation',id:'event-1',kind:'completed' as const,occurredAt:new Date().toISOString()};
    await assert.rejects(foreign.record(item.id,proof,event));
    await assert.rejects(owner.record(item.id,proof,{...event,generation:'other'}));
    await assert.rejects(owner.record(item.id,proof,{...event,occurredAt:new Date(Date.now()-360000).toISOString()}));
    assert.equal(await owner.record(item.id,proof,event),true);
    assert.equal(await owner.record(item.id,proof,event),false);
    assert.deepEqual(await foreign.pending(),[]);
    const pending=await owner.pending(); assert.equal(pending.length,1);
    assert.equal(await foreign.markDelivered(pending[0]),false);
    const voice=new VoiceRoom({list:async()=>[]} as unknown as JobStore,()=>{},false,undefined,new Map(),undefined,undefined,owner);
    voice['sessions'].set('phone-test',Date.now()+60000);
    const sent:string[]=[];
    const room={remoteParticipants:new Map([['phone-test',{identity:'phone-test'}]]),localParticipant:{publishData:async(data:Uint8Array)=>{sent.push(JSON.parse(new TextDecoder().decode(data)).text);}}};
    const deliver=()=>voice['deliverPairedEvents'](room as unknown as Parameters<VoiceRoom['deliverPairedEvents']>[0]);
    voice['updates'].snooze();
    await deliver(); assert.deepEqual(sent,[]); assert.equal((await owner.pending()).length,1);
    await store.revoke(item.id);
    assert.deepEqual(await owner.pending(),[]);
    await deliver(); assert.deepEqual(sent,[]);
    await assert.rejects(owner.record(item.id,proof,event));
  } finally {await db.close();}
});

test('paired blocked event speaks a fixed urgent message once; ambiguous aliases do not speak', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const store=new PairingStore(db,'issuer','owner'), events=new PairedEvents(db,'issuer','owner');
    async function pair() {const proof=randomBytes(32).toString('base64url'); const item=await store.start({displayName:'atlas',sessionId:'session-'+proof,generation:'g',proof}); await store.approve(item.id,'read'); await store.claim(item.id,proof); return {...item,proof,sessionId:'session-'+proof};}
    const a=await pair(),b=await pair();
    const event={sessionId:a.sessionId,generation:'g',id:'one',kind:'blocked' as const,occurredAt:new Date().toISOString()};
    await events.record(a.id,a.proof,event); assert.deepEqual(await events.pending(),[]);
    await store.revoke(b.id);
    const voice=new VoiceRoom({list:async()=>[]} as unknown as JobStore,()=>{},false,undefined,new Map(),undefined,undefined,events);
    voice['sessions'].set('phone-test',Date.now()+60000); voice['updates'].snooze();
    const sent:string[]=[];
    const room={remoteParticipants:new Map([['phone-test',{identity:'phone-test'}]]),localParticipant:{publishData:async(data:Uint8Array)=>{sent.push(JSON.parse(new TextDecoder().decode(data)).text);}}};
    const deliver=()=>voice['deliverPairedEvents'](room as unknown as Parameters<VoiceRoom['deliverPairedEvents']>[0]);
    await deliver(); await deliver();
    assert.deepEqual(sent,['Session atlas on paired needs your input.']);
  } finally {await db.close();}
});

test('manual digest respects revocation and retains recent events while snoozed', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const store=new PairingStore(db,'issuer','owner'), events=new PairedEvents(db,'issuer','owner');
    const proof=randomBytes(32).toString('base64url');
    const pair=await store.start({displayName:'atlas',sessionId:'session',generation:'g',proof});
    await store.approve(pair.id,'read'); await store.claim(pair.id,proof);
    const event={sessionId:'session',generation:'g',id:'one',kind:'completed' as const,occurredAt:new Date().toISOString()};
    await events.record(pair.id,proof,event);
    const voice=new VoiceRoom({list:async()=>[]} as unknown as JobStore,()=>{},false,undefined,new Map(),undefined,undefined,events);
    voice['updates'].snooze();
    assert.equal(await voice['digestUpdates'](),'Session atlas on paired has finished.');
    assert.equal(await voice['digestUpdates'](),'No pending updates.');
    await events.record(pair.id,proof,{...event,id:'two'});
    await store.revoke(pair.id);
    assert.equal(await voice['digestUpdates'](),'No pending updates.');
  } finally {await db.close();}
});

test('worker turn progress requires a current lease and does not complete the job', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const { JobStore }=await import('./jobs.js');
    const jobs=new JobStore(db), job=await jobs.create('turn-events','example');
    const lease=(await jobs.claim(60,'fixture'))!;
    assert.equal(await jobs.recordTurnEvents(job.id,randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5'),['completed']),0);
    assert.equal(await jobs.recordTurnEvents(job.id,lease.leaseId,['started','completed']),2);
    assert.equal((await jobs.list())[0].status,'running');
    assert.deepEqual((await jobs.history(job.id)).map(e=>e.kind),['queued','running','worker_progress','worker_progress']);
    await assert.rejects(jobs.recordTurnEvents(job.id,lease.leaseId,['raw stdout']));
  } finally {await db.close();}
});

test('agent event ingestion is rate bounded', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const store=new PairingStore(db,'issuer','owner'), events=new PairedEvents(db,'issuer','owner');
    const proof=randomBytes(32).toString('base64url');
    const pair=await store.start({displayName:'atlas',sessionId:'session',generation:'g',proof});
    await store.approve(pair.id,'read'); await store.claim(pair.id,proof);
    const event={sessionId:'session',generation:'g',kind:'progress' as const,occurredAt:new Date().toISOString()};
    for (let n=0;n<60;n++) assert.equal(await events.record(pair.id,proof,{...event,id:'e'+n}),true);
    await assert.rejects(events.record(pair.id,proof,{...event,id:'overflow'}));
    assert.equal((await events.pending()).length,60);
  } finally {await db.close();}
});

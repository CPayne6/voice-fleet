import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from './database';
import {HostedDevices} from './hosted-devices';
import {HostedEvents} from './hosted-events';
import {HostedBrokers} from './hosted-broker';
import {HostedVoices} from './hosted-voice';
import {dataUpdate,deliveryControl} from '@fleet/voice';

test('hosted claims recover after failure or restart and never cross owners or revoked grants',async()=>{
 const db=new PGlite();try{
  await migrate(sql=>db.exec(sql));
  const owner={issuer:'issuer',subject:'alice'},other={issuer:'issuer',subject:'bob'};
  const devices=new HostedDevices(db,'https://owner.example.invalid'),events=new HostedEvents(db),proof=randomBytes(32).toString('base64url');
  const device=await devices.start({proof,bindings:[{provider:'codex',displayName:'atlas',sessionId:'session',generation:'generation'}]});
  await devices.preview(owner,device.code);await devices.approve(owner,device.id,'followup');const binding=(await devices.claim(device.id,proof)).bindings[0];
  const record=(id:string)=>events.record(device.id,binding.id,proof,{sessionId:'session',generation:'generation',id,kind:'completed',occurredAt:new Date().toISOString()});
  await record('one');const event=(await events.pending(owner))[0];const token=await events.claim(owner,event);assert.ok(token);
  assert.equal(await events.claim(owner,event),null);assert.equal(await events.valid(other,event,token),false);assert.equal(await events.confirm(other,event,token),false);
  await db.query("UPDATE identity.hosted_events SET claim_until=now()-interval '1 second'");
  const restarted=new HostedEvents(db),next=await restarted.claim(owner,event);assert.ok(next);assert.notEqual(token,next);assert.equal(await events.confirm(owner,event,token),false);
  await restarted.unclaim(owner,event,next);
  const voices=new HostedVoices(new HostedBrokers(devices),restarted),voice=voices.room(owner);
  const base={status:async()=>'',queue:async()=>{},updates:()=>'',prepareDigest:()=>voice['prepareHostedDigest']()};
  let delivery=deliveryControl(base);const payload=new TextEncoder().encode('digest');
  assert.match((await dataUpdate(payload,'phone-test',()=>true,delivery.control))!.text,/atlas/);await delivery.failed();
  delivery=deliveryControl(base);assert.match((await dataUpdate(payload,'phone-test',()=>true,delivery.control))!.text,/atlas/);assert.equal(await delivery.valid(),true);await delivery.delivered();
  assert.deepEqual(await events.pending(owner),[]);
  await record('two');const revoked=(await events.pending(owner))[0];const claim=await events.claim(owner,revoked);assert.ok(claim);await devices.revokeDevice(owner,device.id);
  assert.equal(await events.valid(owner,revoked,claim),false);assert.equal(await events.confirm(owner,revoked,claim),false);assert.deepEqual(await events.pending(owner),[]);
  await voices.close();
 }finally{await db.close();}
});

test('hosted proactive delivery waits for ready and retries with stable event id',async()=>{
 const db=new PGlite();try{
  await migrate(sql=>db.exec(sql));const owner={issuer:'issuer',subject:'alice'},devices=new HostedDevices(db,'https://owner.example.invalid'),events=new HostedEvents(db),proof=randomBytes(32).toString('base64url');
  const device=await devices.start({proof,bindings:[{provider:'codex',displayName:'atlas',sessionId:'session',generation:'g'}]});await devices.preview(owner,device.code);await devices.approve(owner,device.id,'read');const binding=(await devices.claim(device.id,proof)).bindings[0];
  await events.record(device.id,binding.id,proof,{sessionId:'session',generation:'g',id:'one',kind:'completed',occurredAt:new Date().toISOString()});
  const voices=new HostedVoices(new HostedBrokers(devices),events),voice=voices.room(owner);voice['sessions'].set('phone-test',Date.now()+60000);
  const packets:any[]=[];let fail=true;const room={remoteParticipants:new Map([['phone-test',{identity:'phone-test'}]]),localParticipant:{publishData:async(data:Uint8Array)=>{packets.push(JSON.parse(new TextDecoder().decode(data)));if(fail)throw Error('offline');}}};
  await voice['deliverPairedEvents'](room as never);assert.equal(packets.length,0);voice['readyPhones'].add('phone-test');await voice['deliverPairedEvents'](room as never);assert.equal(packets.length,1);assert.match(packets[0].eventId,/^[a-f0-9]{64}$/);
  fail=false;await voice['deliverPairedEvents'](room as never);assert.equal(packets.length,2);assert.equal(packets[0].eventId,packets[1].eventId);await voice['deliverPairedEvents'](room as never);assert.equal(packets.length,2);await voices.close();
 }finally{await db.close();}
});

test('failed database confirmation does not suppress a later resend',async()=>{
 const db=new PGlite();try{
  await migrate(sql=>db.exec(sql));const owner={issuer:'issuer',subject:'alice'},devices=new HostedDevices(db,'https://owner.example.invalid'),events=new HostedEvents(db),proof=randomBytes(32).toString('base64url');
  const device=await devices.start({proof,bindings:[{provider:'codex',displayName:'atlas',sessionId:'session',generation:'g'}]});await devices.preview(owner,device.code);await devices.approve(owner,device.id,'read');const binding=(await devices.claim(device.id,proof)).bindings[0];
  await events.record(device.id,binding.id,proof,{sessionId:'session',generation:'g',id:'one',kind:'completed',occurredAt:new Date().toISOString()});
  const voices=new HostedVoices(new HostedBrokers(devices),events),voice=voices.room(owner);voice['sessions'].set('phone-test',Date.now()+60000);voice['readyPhones'].add('phone-test');
  const packets:any[]=[];const room={remoteParticipants:new Map([['phone-test',{identity:'phone-test'}]]),localParticipant:{publishData:async(data:Uint8Array)=>{packets.push(JSON.parse(new TextDecoder().decode(data)));}}};
  const confirm=events.confirm.bind(events);let fail=true;events.confirm=async(...args)=>{if(fail){fail=false;throw Error('database offline');}return confirm(...args);};
  await assert.rejects(voice['deliverPairedEvents'](room as never));await db.query("UPDATE identity.hosted_events SET claim_until=now()-interval '1 second'");await voice['deliverPairedEvents'](room as never);
  assert.equal(packets.length,2);assert.equal(packets[0].eventId,packets[1].eventId);assert.deepEqual(await events.pending(owner),[]);await voices.close();
 }finally{await db.close();}
});

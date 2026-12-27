import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {WakeGate} from '@fleet/core';
import {ManualCommand} from '@fleet/voice/dist/manual-command';
import {handleTranscript} from '@fleet/voice/dist/commands';
import {HostedBrokers} from './hosted-broker';
import {HostedDevices,type HostedOwner} from './hosted-devices';
import {HostedEvents} from './hosted-events';
import {HostedVoices} from './hosted-voice';
import {migrate} from './database';

test('only woken requests beyond Fleet controls are eligible for a voice manager',()=>{
  const resolve=(text:string,enabled=true)=>new ManualCommand().resolve(text,new WakeGate(),'Fleet',enabled);
  assert.deepEqual(resolve('Fleet, investigate the failing tests'), {command:'investigate the failing tests',manager:true});
  assert.deepEqual(resolve('Fleet, check status'),{command:'check status'});
  assert.deepEqual(resolve('Fleet, tell session scout on paired to fix it'),{command:'tell session scout on paired to fix it'});
  for (const text of ['investigate the failing tests','Fleet, approve the job','Fleet, confirm start scout on',
    'Fleet, tell session scout on paired','Fleet, start agent scout on lab for project atlas to deploy']) {
    assert.ok('reply' in resolve(text),text);
  }
  assert.ok('reply' in resolve('Fleet, investigate the failing tests',false));
});

test('manager consent binds one phone call to one owner, device, session, generation and grant version',async()=>{
  const db=new PGlite();
  const alice={issuer:'issuer',subject:'alice'},bob={issuer:'issuer',subject:'bob'};
  const store=new HostedDevices(db,'https://owner.example.invalid'),brokers=new HostedBrokers(store,2000);
  const voices=new HostedVoices(brokers,new HostedEvents(db));
  async function pair(owner:HostedOwner,sessionId:string,grant:'followup'|'read'='followup') {
    const proof=randomBytes(32).toString('base64url');
    const device=await store.start({proof,bindings:[{provider:'codex',displayName:'same',sessionId,generation:'g'}]});
    await store.preview(owner,device.code);
    await store.approve(owner,device.id,grant);
    const binding=(await store.claim(device.id,proof)).bindings[0];
    const auth=[device.id,binding.id,proof,sessionId,'g'] as const;
    return {
      snapshot:{deviceId:device.id,id:binding.id,sessionId,generation:'g'},
      poll:()=>brokers.poll(...auth),
      reply:(requestId:string,result:unknown)=>brokers.result(...auth,requestId,{sessionId,generation:'g',...result as object}),
    };
  }
  const identity='phone-test';
  async function call(owner:HostedOwner){
    const room=voices.room(owner);
    room['sessions'].set(identity,Date.now()+60000);
    room['readyPhones'].add(identity);
    const version=await room['manager']!.version();
    if(version)room['managerVersions'].set(identity,version);
    const control={...room['managerControls'](),...room['connectorVoiceControls'](),status:async()=>'status',queue:async()=>{}};
    return async(text:string,woken=true)=>(await handleTranscript(Buffer.from(JSON.stringify({type:'transcript',text})),control,undefined,identity,woken))!;
  }
  try{
    await migrate(sql=>db.exec(sql));
    const a=await pair(alice,'manager'),target=await pair(alice,'target'),foreign=await pair(bob,'manager'),read=await pair(alice,'reader','read');
    for(const denied of [[read.snapshot],[foreign.snapshot],[a.snapshot,a.snapshot],[a.snapshot,foreign.snapshot],
      [{...a.snapshot,generation:'stale'}],[{...a.snapshot,deviceId:target.snapshot.deviceId}]])
      await assert.rejects(store.setManager(alice,null,denied));
    await store.setManager(alice,null,[a.snapshot,target.snapshot]);
    const version=(await store.manager(alice))!.version;
    assert.deepEqual((await store.manager(alice))!.targetBindingIds,[target.snapshot.id]);
    assert.equal(await store.manager(bob),null);
    const ask=await call(alice),other=await call(bob);
    const message='review the failing tests';
    assert.match(await other(message),/No voice manager/);
    assert.match(await ask(message,false),/not supported/);
    assert.equal(await ask('check status'),'status');
    assert.match(await ask('drop database'),/Cannot send/);
    assert.match(await ask(message),/unavailable/); // offline
    await a.poll();
    assert.match(await ask('tell session same on paired to fix it'),/ambiguous/);
    const answer=ask(message);
    for (const op of ['progress','followup']) {
      let pending;
      for(let i=0;i<60 && !pending;i++){
        pending=await a.poll();
        if(!pending)await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.ok(pending);
      assert.equal(pending.op,op);
      assert.equal(await target.poll(),null);
      assert.equal(await foreign.poll(),null);
      if(op==='progress')await a.reply(pending.id,{state:'running',canFollowUp:true});
      else {
        assert.equal(pending.message,message);
        const receipt={idempotencyKey:pending.idempotencyKey,requestId:randomUUID(),response:'Tests found.'};
        await assert.rejects(target.reply(pending.id,receipt));
        await a.reply(pending.id,receipt);
      }
    }
    assert.equal(await answer,'Manager same: Tests found.');
    const room=voices.room(alice);
    const sent:string[]=[];
    const participants=new Map([[identity,{identity}],['phone-other',{identity:'phone-other'}]]);
    room['connection']=Promise.resolve({
      remoteParticipants:participants,disconnect:async()=>{},
      localParticipant:{publishData:async(payload:Uint8Array,options:{destination_identities:string[]})=>{
        assert.deepEqual(options.destination_identities,[identity]);
        sent.push(JSON.parse(new TextDecoder().decode(payload)).text);
      }}
    } as never);
    const deferred=async()=>{
      const pending=ask(message),receipt=randomUUID();
      for(const op of ['progress','followup']) {
        let request;
        for(let i=0;i<60 && !request;i++){
          request=await a.poll();
          if(!request)await new Promise(resolve=>setTimeout(resolve,10));
        }
        assert.ok(request);
        assert.equal(request.op,op);
        if(op==='progress')await a.reply(request.id,{state:'running',canFollowUp:true});
        else {
          assert.equal(request.managerVoice,true);
          await a.reply(request.id,{idempotencyKey:request.idempotencyKey,requestId:receipt});
        }
      }
      assert.match(await pending,/Instruction accepted/);
      return (text?:string)=>brokers.broker(alice).finishTurn(a.snapshot.id,receipt,version,text);
    };
    const finish=await deferred();
    await finish('Ready.');
    await assert.rejects(finish('Replay.'));
    const noShare=await deferred();
    await noShare();
    const disconnected=await deferred();
    participants.delete(identity);
    await assert.rejects(disconnected('Private.'));
    participants.set(identity,{identity});
    const changed=await deferred();
    await store.setManager(alice,version,[target.snapshot]);
    await assert.rejects(changed('Old grant.'));
    assert.deepEqual(sent,['Manager same: Ready.','Manager same replied without sharing the answer.']);
    await assert.rejects(store.setManager(alice,version,[a.snapshot]));
    await target.poll();
    assert.match(await ask(message),/unavailable/);
    assert.equal(await target.poll(),null);
    const refreshed=await call(alice);
    voices.room(alice)['readyPhones'].delete(identity);
    assert.match(await refreshed(message),/No voice manager/);
    voices.room(alice)['readyPhones'].add(identity);
    await store.revoke(alice,target.snapshot.deviceId,target.snapshot.id);
    assert.equal(await store.manager(alice),null);
    assert.match(await refreshed(message),/unavailable/);
    assert.equal(await a.poll(),null);
  } finally {await voices.close();await db.close();}
});

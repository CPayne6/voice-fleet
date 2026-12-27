import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {PGlite} from '@electric-sql/pglite';
import {HostedBrokers} from './hosted-broker';
import {HostedDevices} from './hosted-devices';
import {HostedEvents} from './hosted-events';
import {HostedVoices} from './hosted-voice';
import {HostedDelegation} from './hosted-delegation';
import {migrate} from './database';

const {acceptManager}=require('../../../packages/fleet-connect/cli.cjs');

test('continuous local manager delegates two phone requests without rearming or broadcasting results',async()=>{
  const db=new PGlite();
  const owner={issuer:'issuer',subject:'alice'};
  const devices=new HostedDevices(db,'https://owner.example.invalid');
  const brokers=new HostedBrokers(devices,8000);
  const service=new HostedDelegation(devices,brokers);
  const voices=new HostedVoices(brokers,new HostedEvents(db));
  async function pair(displayName:string) {
    const proof=randomBytes(32).toString('base64url'),sessionId=displayName+'-session',generation='g';
    const device=await devices.start({proof,bindings:[{provider:'codex',displayName,sessionId,generation}]});
    await devices.preview(owner,device.code);
    await devices.approve(owner,device.id,'followup');
    const binding=(await devices.claim(device.id,proof)).bindings[0];
    const auth=[device.id,binding.id,proof,sessionId,generation] as const;
    const poll=()=>brokers.poll(...auth);
    await poll();
    return {
      snapshot:{deviceId:device.id,id:binding.id,sessionId,generation},
      context:{deviceId:device.id,bindingId:binding.id,proof},
      async next(){
        for(let i=0;i<250;i++){
          const pending=await poll();
          if(pending)return pending;
          await sleep(20);
        }
        throw Error('Timed out waiting for '+displayName);
      },
      reply:(id:string,value:object)=>brokers.result(...auth,id,{sessionId,generation,...value}),
    };
  }
  try{
    await migrate(sql=>db.exec(sql));
    const lead=await pair('lead'),child=await pair('atlas');
    await devices.setManager(owner,null,[lead.snapshot,child.snapshot]);
    const room=voices.room(owner),phone='phone-test';
    const sent:Array<{text:string;to:string[]}>=[];
    room['connection']=Promise.resolve({
      remoteParticipants:new Map([[phone,{identity:phone}],['other',{identity:'other'}]]),
      disconnect:async()=>{},
      localParticipant:{publishData:async(data:Uint8Array,options:{destination_identities:string[]})=>{
        sent.push({text:JSON.parse(Buffer.from(data).toString()).text,to:options.destination_identities});
      }},
    } as never);
    room['sessions'].set(phone,Date.now()+60000);
    room['readyPhones'].add(phone);
    room['managerVersions'].set(phone,(await devices.manager(owner))!.version);
    const active={...lead.snapshot,grant:'followup',shareAnswers:true};
    const seen=new Set();
    for(const n of [1,2]) {
      const ask=room['managerControls']().managerInstruction!(phone,'ask atlas to check case '+n);
      const progress=await lead.next();
      assert.equal(progress.op,'progress');
      await lead.reply(progress.id,{state:'running',canFollowUp:true});
      const item=await lead.next();
      assert.equal(item.managerVoice,true);
      const args={active,item,current:{},base:'',enabled:true,persist:()=>{},guard:()=>{},
        send:async (_origin:string,path:string,body:Parameters<HostedDelegation['run']>[2]&{result:object})=>{
          if(path==='/result')return lead.reply(body.requestId,body.result);
          return service.run(path.slice(1) as Parameters<HostedDelegation['run']>[0],lead.context,body);
        }};
      await acceptManager(args);
      assert.match(await ask,/accepted/);
      const job=await child.next();
      assert.equal(job.message,'check case '+n);
      assert.ok(job.idempotencyKey && !seen.has(job.idempotencyKey));
      seen.add(job.idempotencyKey);
      await child.reply(job.id,{requestId:randomUUID(),idempotencyKey:job.idempotencyKey});
      const check=await child.next();
      assert.equal(check.delegationKey,job.idempotencyKey);
      await child.reply(check.id,{delegationKey:check.delegationKey,delegationState:'completed',delegationReply:'case '+n+' passed'});
      for(let i=0;i<100 && sent.length<n;i++)await sleep(20);
      assert.deepEqual(sent[n-1],{text:'Manager lead: atlas: case '+n+' passed',to:[phone]});
      await assert.rejects(acceptManager(args),/unavailable/);
    }
    assert.equal(sent.length,2);
  } finally {await db.close();}
});

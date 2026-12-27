import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import { WakeGate } from '@fleet/core';
import { handleTranscript } from '@fleet/voice/dist/commands';
import { ManualCommand } from '@fleet/voice/dist/manual-command';
import { migrate } from './database';
import { HostedDevices } from './hosted-devices';
import { HostedBrokers } from './hosted-broker';
import { HostedEvents } from './hosted-events';
import { HostedVoices } from './hosted-voice';
import { createHostedHttp } from './hosted-http';

const { createRuntime } = require('../../../packages/fleet-connect/plugin-runtime.cjs');
const { createServer } = require('../../../packages/fleet-connect/plugin-server.cjs');
const { post } = require('../../../packages/fleet-connect/cli.cjs');
const base = (server:Server) => 'http://127.0.0.1:' + (server.address() as {port:number}).port;

async function until(condition:()=>boolean) {
  const deadline=Date.now()+60000;
  while (!condition()) {
    assert.ok(Date.now()<deadline,'Manager flow timed out');
    await wait(30);
  }
}

test('one voice turn reaches two approved chats and returns only their correlated results to the same phone', async () => {
  const db=new PGlite();
  const workspace=mkdtempSync(join(tmpdir(),'fleet-manager-call-'));
  const owner={issuer:'https://issuer.invalid',subject:'owner'};
  const ownerOrigin='https://owner.invalid',deviceOrigin='https://device.invalid';
  const devices=new HostedDevices(db,ownerOrigin),brokers=new HostedBrokers(devices);
  const events=new HostedEvents(db),voices=new HostedVoices(brokers,events);
  const apps=createHostedHttp(devices,async token=>{
    assert.equal(token,'test-owner');
    return owner;
  },ownerOrigin,brokers,events,undefined,voices);
  const api=apps.owner.listen(0,'127.0.0.1'),device=apps.device.listen(0,'127.0.0.1');
  const sessions:Array<{close():Promise<void>}>=[];
  try {
    await Promise.all([once(api,'listening'),once(device,'listening')]);
    await migrate(sql=>db.exec(sql));
    const request=async (route:string,body?:object)=>{
      const response=await fetch(base(api)+'/api/'+route,{
        headers:{Origin:ownerOrigin,'Cf-Access-Jwt-Assertion':'test-owner','Content-Type':'application/json'},
        ...(body ? {method:'POST',body:JSON.stringify(body)} : {}),
      });
      assert.ok(response.ok,route+' returned '+response.status);
      return response.status===204 ? null : await response.json() as any;
    };
    const localDevice=(url:URL,init:RequestInit)=>{
      assert.equal(url.origin,deviceOrigin);
      return fetch(base(device)+url.pathname,init);
    };
    const connect=async (alias:string,provider:'codex'|'claude')=>{
      const runtime=createRuntime({
        stateDirectory:join(workspace,'private'),fetch:localDevice,pollIntervalMs:100,
        send:(origin:string,route:string,body:object,proof:string)=>post(origin,route,body,proof,localDevice),
      });
      const plugin=createServer({provider,runtime,
        identify:()=>({localIdentity:provider+':'+alias,workspace}),
        requestSetup:async()=>({provider,workspace,alias,ownerOrigin,deviceOrigin,shareAnswers:true,
          openApproval:async (destination:string)=>{
            const url=new URL(destination);
            assert.equal(url.origin,ownerOrigin);
            const preview=await request('devices/preview',{code:url.searchParams.get('code')});
            assert.equal(preview.bindings[0].displayName,alias);
            await request('devices/'+preview.id+'/approve',{grant:'followup'});
          },
        }),
      });
      sessions.push(plugin);
      const call=(tool:string,args:object={})=>plugin.call(tool,args);
      assert.equal((await call('link_this_chat')).state,'pending');
      await until(()=>runtime.status().state==='online');
      return {alias,call};
    };
    const [lead,atlas,beacon]=await Promise.all([connect('lead','codex'),connect('atlas','claude'),connect('beacon','codex')]);
    const {bindings}=await request('devices');
    const snapshot=(alias:string)=>{
      const {deviceId,id,generation,sessionId,connectorOnline}=bindings.find((binding:any)=>binding.displayName===alias);
      assert.equal(connectorOnline,true);
      return {deviceId,id,generation,sessionId};
    };
    await request('manager',{version:null,bindings:[lead,atlas,beacon].map(chat=>snapshot(chat.alias))});
    const {version}=await request('manager');
    const room=voices.room(owner);
    const phone='phone-one',other='phone-two';
    const sent:Array<{text:string;to:string[]}>= [];
    const remoteParticipants=new Map([phone,other].map(identity=>[identity,{identity}]));
    room['connection']=Promise.resolve({
      remoteParticipants,disconnect:async()=>{},
      localParticipant:{publishData:async(data:Uint8Array,options:{destination_identities:string[]})=>{
        const packet=JSON.parse(Buffer.from(data).toString());
        assert.equal(packet.type,'response');
        sent.push({text:packet.text,to:options.destination_identities});
      }},
    } as any);
    for (const identity of remoteParticipants.keys()) {
      room['sessions'].set(identity,Date.now()+600000);
      room['readyPhones'].add(identity);
      room['managerVersions'].set(identity,version);
    }
    const listening=lead.call('wait_for_phone');
    const voice=new ManualCommand().resolve('Fleet, ask Atlas and Beacon to check their tests',new WakeGate(),'Fleet',true);
    assert.ok('command' in voice && voice.manager);
    const control={...room['managerControls'](),...room.statusVoiceControls(),queue:async()=>assert.fail('Unexpected job')};
    const ack=await handleTranscript(Buffer.from(JSON.stringify({type:'transcript',text:voice.command})),control,undefined,phone,true);
    assert.match(ack??'',/accepted by manager lead/i);
    const turn=await listening;
    assert.equal(turn.instruction,voice.command);
    const {receipt}=turn;
    const listing=await lead.call('list_delegates',{receipt});
    assert.equal(listing.version,version);
    assert.equal(listing.agents.length,2);
    const assign=async(child:typeof atlas)=>{
      const {targetBindingId,expectedSessionId,expectedGeneration}=listing.agents.find((agent:any)=>agent.targetBindingId===snapshot(child.alias).id);
      const key={receipt,version,targetBindingId,expectedSessionId,expectedGeneration,requestId:randomUUID()};
      const job={...key,instruction:'Check tests for '+child.alias};
      const incoming=child.call('wait_for_phone');
      const accepted=await lead.call('delegate_to_agent',job);
      assert.equal(accepted.requestId,key.requestId);
      assert.equal(accepted.status,'accepted');
      const work=await incoming;
      assert.equal(work.instruction,job.instruction);
      return {key,job,finish:(answer:string)=>child.call('reply_to_phone',{receipt:work.receipt,answer}),
        check:()=>lead.call('check_delegation',key)};
    };
    const first=await assign(atlas),second=await assign(beacon);
    await assert.rejects(lead.call('delegate_to_agent',first.job));
    await assert.rejects(lead.call('check_delegation',{...first.key,expectedGeneration:'stale'}));
    await second.finish('Beacon passed.');
    const secondResult=await second.check();
    assert.equal(secondResult.status,'completed');
    assert.equal(secondResult.sessionId,snapshot('beacon').sessionId);
    assert.equal(secondResult.requestId,second.key.requestId);
    assert.equal(secondResult.reply,'Beacon passed.');
    assert.equal((await first.check()).status,'running');
    const crossed=await lead.call('check_delegation',{...second.key,requestId:first.key.requestId});
    assert.equal(crossed.status,'unknown');
    assert.equal(crossed.reply,undefined);
    await first.finish('Atlas needs work.');
    const firstResult=await first.check();
    assert.equal(firstResult.status,'completed');
    assert.equal(firstResult.sessionId,snapshot('atlas').sessionId);
    assert.equal(firstResult.requestId,first.key.requestId);
    assert.equal(firstResult.reply,'Atlas needs work.');
    assert.deepEqual(sent,[]);
    const answer=firstResult.reply+' '+secondResult.reply;
    await lead.call('reply_to_phone',{receipt,answer});
    await assert.rejects(lead.call('reply_to_phone',{receipt,answer}));
    await assert.rejects(first.check());
    await until(()=>sent.length>0);
    assert.deepEqual(sent,[{text:'Manager lead: Atlas needs work. Beacon passed.',to:[phone]}]);
  } finally {
    await Promise.all(sessions.map(session=>session.close()));
    await voices.close();
    for (const server of [device,api]) {server.close();server.closeAllConnections();}
    await db.close();
    rmSync(workspace,{recursive:true,force:true});
  }
});

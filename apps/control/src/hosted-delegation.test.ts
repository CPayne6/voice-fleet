import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from './database';
import {HostedDevices} from './hosted-devices';
import {HostedBrokers} from './hosted-broker';
import {createHostedHttp} from './hosted-http';
const {store}=require('../../../packages/fleet-connect/state.cjs');
const {createExisting,identity}=require('../../../packages/fleet-connect/existing-relay.cjs');
const {post}=require('../../../packages/fleet-connect/cli.cjs');
const {createServer}=require('../../../packages/fleet-connect/plugin-server.cjs');

test('manager MCP delegates only during its phone turn to an approved exact chat and checks correlated work',async t=>{
  const db=new PGlite();
  const directory=mkdtempSync(join(tmpdir(),'fleet-delegation-'));
  t.after(async()=>{rmSync(directory,{recursive:true,force:true});await db.close();});
  await migrate(sql=>db.exec(sql));
  const owner={issuer:'https://issuer.invalid',subject:'alice'};
  const origin='https://owner.invalid';
  const devices=new HostedDevices(db,origin),brokers=new HostedBrokers(devices,3000);
  const apps=createHostedHttp(devices,async()=>owner,origin,brokers);
  const server=apps.device.listen(0,'127.0.0.1');
  t.after(()=>{server.close();server.closeAllConnections();});
  await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const send=(host:string,path:string,body:unknown,proof:string)=>post(host,path,body,proof,
    (url:URL,init:RequestInit)=>fetch(base+url.pathname,init));
  async function setup(name:string,subject='alice') {
    const account={...owner,subject};
    const proof=randomBytes(32).toString('base64url');
    const start=await devices.start({proof,bindings:[{provider:'codex',displayName:name,sessionId:randomUUID(),generation:randomUUID()}]});
    await devices.preview(account,start.code);
    await devices.approve(account,start.id,'followup');
    const {bindings:[member]}=await devices.claim(start.id,proof);
    const localIdentity='codex:'+name,hostHash=identity(localIdentity),file=join(directory,name+'.json');
    store(file,{id:start.id,proof,origin:'https://device.invalid',hostHash,bindings:[{...member,shareAnswers:true}]},{create:true});
    const relay=createExisting({file,hostHash,guard:()=>{},send});
    t.after(()=>relay.stop());
    const {id,sessionId,generation}=member;
    return {relay,localIdentity,proof,snapshot:{deviceId:start.id,id,sessionId,generation}};
  }
  const lead=await setup('lead'),child=await setup('atlas'),other=await setup('foreign','bob');
  await assert.rejects(devices.setManager(owner,null,[lead.snapshot,other.snapshot]));
  await devices.setManager(owner,null,[lead.snapshot,child.snapshot]);
  const runtime={status:()=>({state:'idle'}),linkExisting:async()=>{},close:async()=>{},managerCall:lead.relay.managerCall};
  const plugin=createServer({provider:'codex',runtime,requestSetup:async()=>({}),
    identify:({params}:any)=>({localIdentity:params.id,workspace:directory})});
  t.after(()=>plugin.close());
  const call=(name:string,args:object,id=lead.localIdentity)=>plugin.call(name,args,{id});
  await call('link_this_chat',{});
  await assert.rejects(call('list_delegates',{receipt:'made-up'}));
  const broker=brokers.broker(owner);
  const manager=broker.connector({...lead.snapshot,grant:'followup'},'lead');
  async function pulse(actor:any,work:Promise<any>) {
    let done=false;
    const settled=work.finally(()=>{done=true;});
    void settled.catch(()=>{});
    for(let i=0;i<120&&!done;i++) {await actor.relay.cycle();await wait(5);}
    return settled;
  }
  const listening=lead.relay.waitExisting({localIdentity:lead.localIdentity});
  await pulse(lead,manager.sendFollowUp(lead.snapshot.sessionId,{message:'Inspect tests',idempotencyKey:randomUUID()}));
  const {receipt}=await listening;
  await assert.rejects(call('list_delegates',{receipt},'codex:other'));
  const {version,agents}=await call('list_delegates',{receipt});
  assert.deepEqual(agents.map((agent:any)=>agent.targetBindingId),[child.snapshot.id]);
  const target={receipt,version,targetBindingId:child.snapshot.id,expectedSessionId:child.snapshot.sessionId,
    expectedGeneration:child.snapshot.generation,requestId:randomUUID()};
  const job={...target,instruction:'Check the test output'};
  for (const wrong of [{targetBindingId:other.snapshot.id},{targetBindingId:lead.snapshot.id},{expectedGeneration:'wrong'},{version:'wrong'}])
    await assert.rejects(call('delegate_to_agent',{...job,...wrong}));
  const waiting=child.relay.waitExisting({localIdentity:child.localIdentity});
  const accepted=await pulse(child,call('delegate_to_agent',job));
  assert.equal(accepted.status,'accepted');
  assert.equal(accepted.requestId,job.requestId);
  const task=await waiting;
  assert.equal(task.instruction,job.instruction);
  assert.equal(broker.activeTurn(child.snapshot.id,task.receipt,version),false);
  await assert.rejects(call('delegate_to_agent',job));
  assert.equal((await pulse(child,call('check_delegation',target))).status,'running');
  await child.relay.replyExisting({localIdentity:child.localIdentity,receipt:task.receipt,answer:'Four tests passed.'});
  const reply=await pulse(child,call('check_delegation',target));
  assert.equal(reply.status,'completed');
  assert.equal(reply.reply,'Four tests passed.');
  assert.equal(reply.sessionId,child.snapshot.sessionId);
  const unknown=await pulse(child,call('check_delegation',{...target,requestId:randomUUID()}));
  assert.equal(unknown.status,'unknown');
  assert.equal(unknown.reply,undefined);
  await devices.setManager(owner,version,[lead.snapshot,child.snapshot]);
  await assert.rejects(call('list_delegates',{receipt}));
  await assert.rejects(call('check_delegation',target));
  // A replacement grant invalidates the original turn even if it selects the same sessions.
  const finish=()=>lead.relay.replyExisting({localIdentity:lead.localIdentity,receipt,answer:'Done.'});
  await assert.rejects(finish(),{status:403});
  await assert.rejects(finish(),/Receipt unavailable/);
  await assert.rejects(call('list_delegates',{receipt}));
});

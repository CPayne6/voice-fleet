import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,realpathSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from './database';
import {HostedBrokers} from './hosted-broker';
import {HostedDevices} from './hosted-devices';
import {HostedLaunchers} from './hosted-launchers';
import {HostedEvents} from './hosted-events';
import {HostedEnvironments} from './hosted-environments';
import {createHostedHttp} from './hosted-http';
import {HostedDelegation} from './hosted-delegation';
const {bootstrap}=require('../../../packages/fleet-connect/agent-launcher.cjs');
const {serve}=require('../../../packages/fleet-connect/launcher-server.cjs');
const {load}=require('../../../packages/fleet-connect/state.cjs');
const {runOnce,post}=require('../../../packages/fleet-connect/cli.cjs');
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const key=()=>randomBytes(32).toString('base64url');

test('one trusted launcher grant enrolls exact managed agents, survives restart and revokes descendants',async t=>{
  const db=new PGlite(),tmp=realpathSync(mkdtempSync(join(tmpdir(),'fleet-agents-')));
  t.after(async()=>{await db.close();rmSync(tmp,{force:true,recursive:true});});
  const workspace=join(tmp,'workspace'),stateDirectory=join(tmp,'private');
  mkdirSync(workspace);mkdirSync(stateDirectory,{mode:0o700});
  await migrate(sql=>db.exec(sql));
  const owner={issuer:'https://issuer.invalid',subject:'alice'},other={...owner,subject:'bob'};
  const origin='https://owner.invalid',config={workspace,stateDirectory,origin:'https://device.invalid',project:'atlas',provider:'claude',proof:key()};
  const assignment={...owner,project:config.project,provider:config.provider,workspaceHash:sha(workspace),proofHash:sha(config.proof)};
  const restart=()=>new HostedLaunchers(db,{launchers:[assignment]},owner.issuer);
  const grants=restart(),devices=new HostedDevices(db,origin,grants);
  const brokers=new HostedBrokers(devices),events=new HostedEvents(db,grants.revisions);
  const apps=createHostedHttp(devices,async token=>token==='alice'?owner:other,origin,brokers,events);
  const user=apps.owner.listen(0,'127.0.0.1'),service=apps.device.listen(0,'127.0.0.1');
  await Promise.all([once(user,'listening'),once(service,'listening')]);
  t.after(()=>{for(const s of [user,service]){s.close();s.closeAllConnections();}});
  const phone=(data:any,token='alice',page=origin)=>fetch('http://127.0.0.1:'+(user.address() as any).port+'/api/manager/launchers',{
    method:'POST',headers:{'Cf-Access-Jwt-Assertion':token,Origin:page,'Content-Type':'application/json'},body:JSON.stringify(data)});
  const local=(url:URL,init:RequestInit)=>{
    assert.equal(url.origin,config.origin);
    return fetch('http://127.0.0.1:'+(service.address() as any).port+url.pathname,init);
  };
  const managerProof=key();
  const pairing=await devices.start({proof:managerProof,bindings:[{provider:'codex',displayName:'lead',sessionId:randomUUID(),generation:randomUUID()}]});
  await devices.preview(owner,pairing.code);
  await devices.approve(owner,pairing.id,'followup');
  const {bindings:[lead]}=await devices.claim(pairing.id,managerProof);
  const {id,sessionId,generation}=lead;
  await devices.setManager(owner,null,[{deviceId:pairing.id,id,sessionId,generation}]);
  const managerVersion=(await devices.manager(owner))!.version;
  const [{version,revision}]=await grants.list(owner,managerVersion);
  const consent={version,revision,allow:true,shareAnswers:false,managerVersion};
  assert.deepEqual(await grants.list(other,managerVersion),[]);
  await assert.rejects(bootstrap(config,local));
  assert.equal((await phone(consent,'bob')).status,403);
  assert.equal((await phone(consent,'alice','https://attacker.invalid')).status,403);
  assert.equal((await phone(consent)).status,204);
  assert.equal((await phone(consent)).status,409);
  for(const changes of [{project:'other'},{provider:'codex'},{proof:key()}])await assert.rejects(bootstrap({...config,...changes},local));
  const file=await bootstrap(config,local),state=load(file),child=state.bindings[0];
  assert.equal(child.allowEdits,false);
  assert.equal(child.shareAnswers,false);
  assert.ok(!JSON.stringify(state).includes(config.proof));
  assert.equal(await bootstrap(config,async()=>assert.fail('Restart enrolled a duplicate')),file);
  const restored=new HostedDevices(db,origin,restart());
  const authorize=(d:HostedDevices)=>d.authorize(state.id,child.id,state.proof,child.sessionId,child.generation);
  assert.ok(await authorize(restored));
  assert.equal(await authorize(new HostedDevices(db,origin)),null);
  assert.deepEqual((await restored.manager(owner))?.targetBindingIds,[child.id]);
  assert.equal((await restored.list(other)).length,0);
  await assert.rejects(devices.setManager(owner,managerVersion,[{deviceId:state.id,id:child.id,sessionId:child.sessionId,generation:child.generation}]));
  const childProof=key(),request={project:config.project,provider:config.provider,workspaceHash:sha(workspace),childHash:sha(childProof)};
  const ticket=await grants.issue(config.proof,request);
  await assert.rejects(grants.redeem(key(),ticket));
  await grants.redeem(childProof,ticket);
  await assert.rejects(grants.redeem(childProof,ticket));
  const expired=key(),oldTicket=await grants.issue(config.proof,{...request,childHash:sha(expired)});
  await db.query("UPDATE identity.launcher_tickets SET expires_at=now()-interval '1 second'");
  await assert.rejects(grants.redeem(expired,oldTicket));
  const broker=brokers.broker(owner),receipt=randomUUID();
  const turn=broker.connector({...lead,grant:'followup'},'lead').sendFollowUp(sessionId,{message:'Check the project',idempotencyKey:randomUUID()});
  const item=await brokers.poll(pairing.id,id,managerProof,sessionId,generation);
  assert.ok(item);
  await brokers.result(pairing.id,id,managerProof,sessionId,generation,item.id,{sessionId,generation,requestId:receipt,idempotencyKey:item.idempotencyKey});
  await turn;
  const delegate=new HostedDelegation(devices,brokers);
  const assignmentPromise=delegate.run('delegate',{deviceId:pairing.id,bindingId:id,proof:managerProof},{
    receipt,version:managerVersion,sessionId,generation,targetBindingId:child.id,expectedSessionId:child.sessionId,
    expectedGeneration:child.generation,requestId:randomUUID(),instruction:'Check the project'});
  let calls=0;
  const send=(base:string,route:string,body:any,proof:string)=>post(base,route,body,proof,local);
  for(let i=0;i<8 && !calls;i++) await runOnce(file,child.id,send,async (state:any,item:any)=>{
    assert.equal(state.workspace,workspace);assert.equal(item.message,'Check the project');calls++;
    return {sessionId:state.sessionId,generation:state.generation,idempotencyKey:item.idempotencyKey,requestId:randomUUID()};
  });
  assert.equal((await assignmentPromise as any).status,'accepted');
  assert.equal(calls,1);
  // A local launcher consumes the existing HTTP provisioning contract. It never receives a task.
  const token=key();
  let automaticCalls=0;
  const start=()=>serve(config,token,0,{fetcher:local,interval:50,execute:async(member:any,request:any)=>{
    assert.equal(member.allowEdits,false);
    assert.equal(member.workspace,workspace);
    assert.equal(request.message,'Review the new workspace');
    automaticCalls++;
    return {sessionId:member.sessionId,generation:member.generation,idempotencyKey:request.idempotencyKey,requestId:randomUUID()};
  }});
  let listener=await start();
  try {
    const baseUrl='http://127.0.0.1:'+listener.port;
    const anonymous=await fetch(baseUrl+'/v1/environments/provision',{method:'POST'});
    assert.equal(anonymous.status,403);
    const environments=new HostedEnvironments(db,{connectors:[{...owner,name:'workstation',driver:'http-environment',
      projects:['atlas'],token,baseUrl,allowProvision:true,timeoutMs:20000}]},owner.issuer);
    const [entry]=await environments.list(owner);
    const args={revision:entry.revision,version:entry.version,project:'atlas',name:'beta',idempotencyKey:randomUUID()};
    await assert.rejects(environments.provision(owner,entry.name,args));
    await environments.change(owner,entry.name,{version:entry.version,revision:entry.revision,projects:['atlas'],canProvision:true},'approve');
    args.version=(await environments.list(owner))[0].version;
    await assert.rejects(environments.provision(other,entry.name,args));
    const bad=await fetch(baseUrl+'/v1/environments/provision',{method:'POST',headers:{Authorization:'Bearer '+token,
      'Content-Type':'application/json','Idempotency-Key':args.idempotencyKey},body:JSON.stringify({project:'atlas',name:'beta',task:'Do work'})});
    assert.equal(bad.status,409);
    await environments.provision(owner,entry.name,args);
    await environments.provision(owner,entry.name,args);
    assert.equal(automaticCalls,0);
    const rows=(await devices.list(owner)).filter(row=>row.displayName.startsWith('beta-'));
    assert.equal(rows.length,1);
    const [created]=rows;
    await listener.close();
    listener=await start();
    const repeated=await fetch('http://127.0.0.1:'+listener.port+'/v1/environments/provision',{method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':args.idempotencyKey},
      body:JSON.stringify({project:'atlas',name:'beta'})});
    assert.equal(repeated.status,202);
    assert.equal((await repeated.json()).sessionId,created.sessionId);
    const accepted=await delegate.run('delegate',{deviceId:pairing.id,bindingId:id,proof:managerProof},{
      receipt,version:managerVersion,sessionId,generation,targetBindingId:created.id,expectedSessionId:created.sessionId,
      expectedGeneration:created.generation,requestId:randomUUID(),instruction:'Review the new workspace'});
    assert.equal((accepted as any).status,'accepted');
    assert.equal(automaticCalls,1);
  } finally {await listener.close();}
  const event={sessionId:child.sessionId,generation:child.generation,id:randomUUID(),kind:'completed' as const,occurredAt:new Date().toISOString()};
  await events.record(state.id,child.id,state.proof,event);
  const pending=key(),pendingTicket=await grants.issue(config.proof,{...request,childHash:sha(pending)});
  const [grant]=await grants.list(owner,managerVersion);
  assert.equal((await phone({...consent,allow:false,version:grant.version})).status,204);
  await assert.rejects(grants.redeem(pending,pendingTicket));
  assert.equal(await authorize(restored),null);
  assert.deepEqual(await events.pending(owner),[]);
  await assert.rejects(events.record(state.id,child.id,state.proof,event));
  assert.deepEqual((await restored.manager(owner))?.targetBindingIds,[]);
  await assert.rejects(grants.issue(config.proof,request));
});

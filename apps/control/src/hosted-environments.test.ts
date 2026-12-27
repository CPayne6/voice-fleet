import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { HostedDevices, type HostedOwner } from './hosted-devices';
import { HostedEnvironments } from './hosted-environments';
import { createHostedHttp } from './hosted-http';

const issuer='https://issuer.example.invalid';
const alice={issuer,subject:'alice'};
const origin='https://owner.example.invalid';
const base=(server:Server)=>'http://127.0.0.1:'+(server.address() as {port:number}).port;
const settings={...alice,name:'lab',driver:'http-environment',projects:['atlas','web'],token:'fixture-only',
  baseUrl:'https://provider.example.invalid',allowProvision:true};

test('hosted provisioning requires private issuer and subject bindings with distinct provider scopes',async()=>{
  const db={query:async()=>({rows:[]})};
  assert.equal(HostedEnvironments.load(db,undefined,issuer),undefined);
  for(const invalid of [
    [{...settings,issuer:'https://foreign.example.invalid'}],[{...settings,subject:''}],
    [settings,settings],[settings,{...settings,subject:'bob'}],[{...settings,allowFollowUp:true}],
    [{...settings,driver:'http'}],[{...settings,driver:'aoe'}],[{...settings,name:'paired'}],
  ]) assert.throws(()=>new HostedEnvironments(db,{connectors:invalid},issuer),{code:'invalid-config'});
  const service=new HostedEnvironments(db,{connectors:[{...settings,allowProvision:false}]},issuer);
  assert.deepEqual(await service.list({...alice,issuer:'other'}),[]);
  const [entry]=await service.list(alice);
  await assert.rejects(service.change(alice,'lab',{revision:entry.revision,version:entry.version,
    projects:['atlas'],canProvision:true},'approve'));
});

test('owner grants survive restart, reject cross-account actions and never deliver a session instruction',async t=>{
  const calls:unknown[]=[];
  const provider=createServer((req,res)=>{
    assert.equal(req.url,'/v1/environments/provision');
    assert.equal(req.headers.authorization,'Bearer fixture-only');
    let body='';
    req.setEncoding('utf8').on('data',part=>body+=part);
    req.on('end',()=>{
      const input=JSON.parse(body);
      calls.push(input);
      if(input.name==='lost') { res.writeHead(503).end(); return; }
      res.writeHead(202,{'content-type':'application/json'}).end(JSON.stringify({
        ...input,sessionId:'opaque-secret',requestId:'r',idempotencyKey:req.headers['idempotency-key'],
      }));
    });
  }).listen(0,'127.0.0.1');
  await once(provider,'listening');
  t.after(()=>{provider.close();provider.closeAllConnections();});
  const db=new PGlite();t.after(()=>db.close());
  await migrate(sql=>db.exec(sql));
  const config={connectors:[{...settings,baseUrl:base(provider)}]};
  const service=new HostedEnvironments(db,config,issuer);
  const notifications:HostedOwner[]=[];
  const apps=createHostedHttp(new HostedDevices(db,origin),async subject=>({issuer,subject}),origin,
    undefined,undefined,owner=>notifications.push(owner),undefined,{deviceOrigin:'https://device.example.invalid'},
    undefined,undefined,undefined,service);
  const a=apps.owner.listen(0,'127.0.0.1'),b=apps.device.listen(0,'127.0.0.1');
  await Promise.all([once(a,'listening'),once(b,'listening')]);
  t.after(()=>{for(const server of [a,b]){server.close();server.closeAllConnections();}});
  const request=(path:string,body?:unknown,subject='alice',from=origin,server=a)=>fetch(base(server)+'/api/'+path,{
    headers:{'Cf-Access-Jwt-Assertion':subject,Origin:from,'Content-Type':'application/json'},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  const list=async()=>((await (await request('environments')).json()) as any).environments[0];
  assert.equal((await request('environments',undefined,'')).status,401);
  assert.equal((await request('environments',undefined,'alice',origin,b)).status,404);
  assert.deepEqual(await (await request('environments',undefined,'bob')).json(),{environments:[]});
  assert.doesNotMatch(await (await request('capabilities',undefined,'bob')).text(),/environments/);
  assert.match(await (await request('capabilities')).text(),/"environments":true/);
  const first=await list();
  assert.doesNotMatch(JSON.stringify(first),/fixture|127\.0|token|subject|issuer|secret/);
  assert.equal(first.grant,null);
  const grant={revision:first.revision,version:first.version,projects:['atlas'],canProvision:true};
  const approve='environments/lab/approve',create='environments/lab/provision',revoke='environments/lab/revoke';
  assert.equal((await request(approve,grant,'bob')).status,404);
  assert.equal((await request(approve,grant,'alice','https://other.example.invalid')).status,403);
  assert.equal((await request(approve,{...grant,projects:['foreign']})).status,403);
  assert.equal((await request(approve,{...grant,token:'override'})).status,400);
  assert.equal((await request(approve,grant)).status,204);
  assert.equal((await request(approve,grant)).status,409);
  const active=await list();
  assert.deepEqual(active.grant,{projects:['atlas'],canProvision:true});
  assert.notEqual(active.version,grant.version);
  const createRequest={name:'build',project:'atlas',revision:active.revision,version:active.version,idempotencyKey:'k1'};
  assert.equal((await request(create,createRequest,'bob')).status,404);
  assert.equal((await request(create,{...createRequest,message:'send this'})).status,400);
  assert.equal((await request(create,{...createRequest,project:'web'})).status,403);
  assert.equal((await request(create,{...createRequest,version:first.version})).status,409);
  assert.equal(calls.length,0);
  assert.deepEqual(await (await request(create,createRequest)).json(),{accepted:true});
  assert.equal((await request(create,createRequest)).status,202);
  assert.equal((await request(create,{...createRequest,name:'other'})).status,409);
  assert.deepEqual(calls,[{project:'atlas',name:'build'}]);
  const lost={...createRequest,name:'lost',idempotencyKey:'k2'};
  assert.equal((await request(create,lost)).status,503);
  assert.equal((await request(create,lost)).status,409);
  assert.equal(calls.length,2);
  const restored=new HostedEnvironments(db,config,issuer);
  const connector=(await restored.connectors(alice)).get('lab')!;
  assert.deepEqual(connector.capabilities?.projects,['atlas']);
  assert.equal((await restored.connectors(alice)).get('lab'),connector);
  assert.deepEqual(await connector.listSessions(),[]);
  await assert.rejects(connector.sendFollowUp('anything',{message:'hello',idempotencyKey:'k'}));
  const changed=new HostedEnvironments(db,{connectors:[{...config.connectors[0],token:'changed'}]},issuer);
  assert.equal((await changed.connectors(alice)).size,0);
  const drop={version:active.version,revision:active.revision};
  assert.equal((await request(revoke,drop,'bob')).status,404);
  assert.equal((await request(revoke,drop)).status,204);
  assert.equal((await request(approve,grant)).status,409);
  assert.equal((await restored.connectors(alice)).size,0);
  await assert.rejects(connector.provisionSession!({name:'build',project:'atlas',idempotencyKey:'k3'}),{code:'denied'});
  assert.equal(calls.length,2);
  assert.deepEqual(notifications,[alice,alice]);
});

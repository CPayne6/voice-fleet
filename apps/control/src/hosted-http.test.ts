import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { HostedDevices } from './hosted-devices';
import { HostedBrokers } from './hosted-broker';
import { createHostedHttp } from './hosted-http';
import { ownerMarker } from './owner-marker';
import type { Server } from 'node:http';

test('optional device discovery exposes only configured origins without CORS or Host inference',async()=>{
 const store={} as HostedDevices,owner='https://owner.example.invalid',device='https://device.example.invalid';
 assert.throws(()=>createHostedHttp(store,async()=>({issuer:'i',subject:'s'}),owner,undefined,undefined,undefined,undefined,{deviceOrigin:owner}));
 const apps=createHostedHttp(store,async()=>({issuer:'i',subject:'s'}),owner,undefined,undefined,undefined,undefined,{deviceOrigin:device});
 const a=apps.owner.listen(0,'127.0.0.1'),b=apps.device.listen(0,'127.0.0.1');
 try {
  await Promise.all([new Promise<void>(r=>a.once('listening',r)),new Promise<void>(r=>b.once('listening',r))]);
  const url=(server:Server)=>`http://127.0.0.1:${(server.address() as {port:number}).port}/.well-known/voice-fleet`;
  const response=await fetch(url(b),{headers:{origin:'https://attacker.invalid',host:'other.invalid'}});
  assert.equal(response.status,200);assert.equal(response.headers.get('access-control-allow-origin'),null);
  assert.deepEqual(await response.json(),{deviceOrigin:device,ownerOrigin:owner});
  assert.equal((await fetch(url(a))).status,401);
 }finally{await Promise.all([a,b].map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));}
});

test('separate owner and device routes enforce authentication and isolate owners',async()=>{
  const db=new PGlite(); let a:Server|undefined,b:Server|undefined;
  try {
    await migrate(sql=>db.exec(sql));
    const store=new HostedDevices(db,'https://owner.example.invalid'),brokers=new HostedBrokers(store);
    const apps=createHostedHttp(store,async token=>{
      if(!['alice','bob'].includes(token)) throw Error('invalid');return {issuer:'https://issuer.example',subject:token};
    },'https://owner.example.invalid',brokers);
    a=apps.owner.listen(0,'127.0.0.1');b=apps.device.listen(0,'127.0.0.1');
    await Promise.all([new Promise<void>(r=>a!.once('listening',r)),new Promise<void>(r=>b!.once('listening',r))]);
    const base=(server:Server)=>`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    const call=(server:Server,path:string,body?:unknown,headers:Record<string,string>={})=>fetch(base(server)+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const proof=randomBytes(32).toString('base64url');
    const started=await call(b,'/api/devices/start',{proof,bindings:[{provider:'claude',displayName:'atlas',sessionId:'session',generation:'generation'}]});
    assert.equal(started.status,201);const pending:any=await started.json();
    assert.equal((await call(a,'/api/devices/preview',{code:pending.code})).status,401);
    assert.equal((await call(b,'/api/devices/preview',{code:pending.code})).status,404);
    const alice={'Cf-Access-Jwt-Assertion':'alice',Origin:'https://owner.example.invalid'}, bob={'Cf-Access-Jwt-Assertion':'bob',Origin:'https://owner.example.invalid'};
    assert.equal((await call(a,'/api/devices/preview',{code:pending.code},{'Cf-Access-Jwt-Assertion':'alice',Origin:'https://evil.example'})).status,403);
    assert.equal((await call(a,'/api/devices/preview',{code:pending.code},{'Cf-Access-Jwt-Assertion':'alice'})).status,403);
    const account:any=await (await call(a,'/api/account',undefined,alice)).json();
    assert.equal(account.ownerMarker,ownerMarker('https://issuer.example','alice'));
    assert.equal((await call(a,'/api/devices/preview',{code:pending.code},alice)).status,200);
    assert.equal((await call(a,`/api/devices/${pending.id}/approve`,{grant:'read'},bob)).status,409);
    assert.equal((await call(a,`/api/devices/${pending.id}/approve`,{grant:'read'},alice)).status,204);
    assert.equal((await call(b,`/api/devices/${pending.id}/claim`,{},{})).status,401);
    const headers={Authorization:`Bearer ${proof}`};
    const result:any=await (await call(b,`/api/devices/${pending.id}/claim`,{},headers)).json();
    assert.equal(result.bindings.length,1);
    assert.deepEqual(await (await call(b,`/api/devices/${pending.id}/claim`,{},headers)).json(),result);
    assert.equal((await (await call(a,'/api/devices',undefined,alice)).json() as any).bindings[0].connectorOnline,false);
    const binding=result.bindings[0];
    assert.equal((await call(b,`/api/devices/${pending.id}/bindings/${binding.id}/poll-operations`,{sessionId:binding.sessionId,generation:binding.generation},headers)).status,200);
    assert.equal((await (await call(a,'/api/devices',undefined,alice)).json() as any).bindings[0].connectorOnline,true);
    assert.deepEqual((await (await call(a,'/api/devices',undefined,bob)).json() as any).bindings,[]);
    assert.equal((await call(a,`/api/devices/${pending.id}/revoke`,{},alice)).status,204);
    assert.deepEqual((await (await call(a,'/api/devices',undefined,alice)).json() as any).bindings,[]);
    assert.equal((await call(b,`/api/devices/${pending.id}/claim`,{},headers)).status,409);
  } finally {await Promise.all([a,b].filter(Boolean).map(server=>new Promise<void>(resolve=>server!.close(()=>resolve()))));await db.close();}
});

test('fleet-connect enrolls through hosted HTTP with a verified owner',async()=>{
 const {client,enroll}=require('../../../packages/fleet-connect/enroll.cjs');
 const db=new PGlite();let server:Server|undefined;
 try{
  await migrate(sql=>db.exec(sql));const store=new HostedDevices(db,'https://owner.example.invalid');
  const apps=createHostedHttp(store,async()=>({issuer:'issuer',subject:'owner'}),'https://owner.example.invalid');
  server=apps.device.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server!.once('listening',resolve));
  const local=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const request=client('https://device.example.invalid',(url:URL,options:RequestInit)=>fetch(local+url.pathname,options));
  let approval:Promise<void>;
  const result=await enroll({base:'https://device.example.invalid',ownerOrigin:'https://owner.example.invalid',agents:[{provider:'claude',displayName:'atlas'}],request,show:()=>{},qr:()=>{},wait:async()=>approval,onPending:({response}:{response:{id:string;code:string}})=>{approval=(async()=>{const owner={issuer:'issuer',subject:'owner'};await store.preview(owner,response.code);await store.approve(owner,response.id,'read');})();}});
  assert.equal(result.bindings.length,1);assert.equal(result.bindings[0].displayName,'atlas');assert.equal(result.bindings[0].grant,'read');
 }finally{if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));await db.close();}
});

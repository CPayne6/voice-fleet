import test from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'node:http';import {io as connect} from 'socket.io-client';import {attachHostedLive,notifyHostedOwner} from './hosted-live';
test('hosted sockets deliver only to verified issuer and subject',async()=>{
 const server=createServer();const io=attachHostedLive(server,'https://owner.example.invalid',async token=>{const payload=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString());if(!['alice','bob'].includes(payload.sub))throw Error('invalid');return {issuer:'issuer',subject:payload.sub};});
 server.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));const url=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const token=(sub:string)=>'e30.'+Buffer.from(JSON.stringify({sub,exp:Math.floor(Date.now()/1000)+30})).toString('base64url')+'.x';
 const make=(sub:string)=>connect(url,{transports:['websocket'],extraHeaders:{origin:'https://owner.example.invalid','cf-access-jwt-assertion':token(sub)}});
 const a=make('alice'),b=make('bob');try{
  await Promise.all([a,b].map(s=>new Promise<void>((resolve,reject)=>{s.once('connect',()=>resolve());s.once('connect_error',reject);})));let alice=0,bob=0;a.on('changed',()=>alice++);b.on('changed',()=>bob++);
  notifyHostedOwner(io,{issuer:'issuer',subject:'alice'});await new Promise(resolve=>setTimeout(resolve,50));assert.equal(alice,1);assert.equal(bob,0);
 }finally{a.disconnect();b.disconnect();await new Promise<void>(r=>io.close(()=>r()));}
});

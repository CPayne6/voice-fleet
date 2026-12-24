'use strict';
// Opt-in: pnpm build && node infra/check-postgres/hosted-restart.cjs
// Set FLEET_TEST_PG_BIN to a local PostgreSQL bin directory. Creates only a disposable loopback cluster.
const assert = require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtempSync,rmSync,writeFileSync}=require('node:fs');
const {randomBytes}=require('node:crypto');
const {join,resolve}=require('node:path');
const {tmpdir}=require('node:os');
const net=require('node:net');
const {Client}=require('../../apps/control/node_modules/pg');
const {migrate}=require('../../apps/control/dist/database');
const {HostedDevices}=require('../../apps/control/dist/hosted-devices');
const {HostedEvents}=require('../../apps/control/dist/hosted-events');
const {HostedBrokers}=require('../../apps/control/dist/hosted-broker');
const {HostedVoices}=require('../../apps/control/dist/hosted-voice');
const owner={issuer:'fixture-issuer',subject:'fixture-owner'};
const connect=()=>new Client({host:process.env.PGHOST,port:Number(process.env.PGPORT),user:process.env.PGUSER,password:process.env.PGPASSWORD,database:process.env.PGDATABASE});
async function worker(mode){
 const db=connect();await db.connect();
 if(mode==='reserve'){
  await migrate(sql=>db.query(sql));const devices=new HostedDevices(db,'https://owner.example.invalid'),events=new HostedEvents(db),proof=randomBytes(32).toString('base64url');
  const item=await devices.start({proof,bindings:[{provider:'codex',displayName:'atlas',sessionId:'fixture-session',generation:'fixture-generation'}]});await devices.preview(owner,item.code);await devices.approve(owner,item.id,'read');const binding=(await devices.claim(item.id,proof)).bindings[0];
  await events.record(item.id,binding.id,proof,{sessionId:'fixture-session',generation:'fixture-generation',id:'fixture-event',kind:'completed',occurredAt:new Date().toISOString()});
  const event=(await events.pending(owner))[0];assert.ok(await events.claim(owner,event));
  // Simulate a process crash after reservation without releasing or confirming.
  process.exit(0);
 }
 const events=new HostedEvents(db),voices=new HostedVoices(new HostedBrokers(new HostedDevices(db,'https://owner.example.invalid')),events),voice=voices.room(owner);voice.sessions.set('phone-fixture',Date.now()+60000);voice.readyPhones.add('phone-fixture');
 const packets=[];const room={remoteParticipants:new Map([['phone-fixture',{identity:'phone-fixture'}]]),localParticipant:{publishData:async data=>packets.push(JSON.parse(new TextDecoder().decode(data)))}};
 await voice.deliverPairedEvents(room);assert.equal(packets.length,mode==='recover'?1:0);if(packets.length){assert.match(packets[0].eventId,/^[a-f0-9]{64}$/);assert.match(packets[0].text,/atlas/);}await voices.close();await db.end();
}
async function freePort(){return new Promise((resolvePort,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(error=>error?reject(error):resolvePort(port));});});}
async function run(){
 if(process.argv[2])return worker(process.argv[2]);
 const dir=mkdtempSync(join(tmpdir(),'fleet-hosted-restart-')),data=join(dir,'data'),port=await freePort(),bin=resolve(process.env.FLEET_TEST_PG_BIN||'artifacts/pg-check/bin'),suffix=process.platform==='win32'?'.exe':'';
 const env={...process.env,PGHOST:'127.0.0.1',PGPORT:String(port),PGUSER:'postgres',PGPASSWORD:randomBytes(32).toString('hex'),PGDATABASE:'postgres'};
 const command=(name,args,extra={})=>execFileSync(join(bin,name+suffix),args,{env,windowsHide:true,timeout:60000,...extra});const ctl=(...args)=>command('pg_ctl',['-D',data,'-w',...args],{stdio:'inherit'});let started=false;
 try{
  const password=join(dir,'password');writeFileSync(password,env.PGPASSWORD+'\n',{mode:0o600,flag:'wx'});command('initdb',['-D',data,'--no-locale','-E','UTF8','-U','postgres','-A','scram-sha-256','--pwfile='+password,...(process.env.FLEET_TEST_PG_SHARE?['-L',process.env.FLEET_TEST_PG_SHARE]:[])]);rmSync(password);
  ctl('-l',join(dir,'postgres.log'),'-o',`-h 127.0.0.1 -p ${port}${process.platform==='win32'?'':" -c unix_socket_directories=''"}`,'start');started=true;
  const child=mode=>execFileSync(process.execPath,[__filename,mode],{env,windowsHide:true,timeout:60000,stdio:'inherit'});child('reserve');
  const db=new Client({host:env.PGHOST,port,user:env.PGUSER,password:env.PGPASSWORD,database:env.PGDATABASE});await db.connect();try{const claim=await db.query('SELECT claim_token,delivered_at FROM identity.hosted_events');assert.equal(claim.rows.length,1);assert.ok(claim.rows[0].claim_token);assert.equal(claim.rows[0].delivered_at,null);await db.query("UPDATE identity.hosted_events SET claim_until=now()-interval '1 second'");}finally{await db.end();}
  child('recover');child('verify');console.log('PostgreSQL restart recovery: reserved event recovered once after lease expiry.');
 }finally{if(started)ctl('-m','fast','stop');rmSync(dir,{recursive:true,force:true,maxRetries:3});}
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});

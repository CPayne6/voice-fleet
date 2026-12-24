'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const {createRequire}=require('node:module'),{fork}=require('node:child_process');
const source=process.env.FLEET_TEST_SOURCE,appDir=process.env.FLEET_TEST_APP;
const req=createRequire(path.join(source,'apps/control/dist/main.js'));
req('@nestjs/common').Logger.overrideLogger(false);
const {PGlite}=req('@electric-sql/pglite'),{migrate}=req('./database'),{JobStore}=req('./jobs'),{createApp}=req('./main'),{handleTranscript}=req('@fleet/voice/dist/commands');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,timeout=20000){const end=Date.now()+timeout;while(Date.now()<end){const value=fn();if(value)return value;await sleep(30);}throw Error('Fixture timed out');}
(async()=>{
 process.env.CF_ACCESS_TEAM='fixture';process.env.FLEET_PLUGIN_OWNER_SUB='owner';
 const db=new PGlite();let server,io;const children=[];
 try{
  await migrate(sql=>db.exec(sql));
  const created=await createApp(new JobStore(db),async token=>{if(token!=='owner-fixture')throw Error('denied');return 'owner';},'disabled',undefined,undefined,db,async token=>{if(token!=='agent-fixture')throw Error('denied');});
  server=created.app;io=created.io;await server.listen(0,'127.0.0.1');const base=await server.getUrl();
  const post=(route,body)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json','Cf-Access-Jwt-Assertion':'owner-fixture'},body:JSON.stringify(body)});
  async function start(alias){
   const messages=[],child=fork(path.join(appDir,'plugin.cjs'),[alias,base],{cwd:appDir,stdio:['ignore','ignore','ignore','ipc']});children.push(child);
   child.on('message',m=>messages.push(m));
   const pending=await until(()=>messages.find(m=>m.type==='pending')||(child.exitCode!==null&&(()=>{throw Error('Plugin exited before enrollment')})()));
   assert.equal((await post('/api/pairing/preview',{code:pending.code})).status,201);
   assert.equal((await post(`/api/pairing/${pending.id}/approve`,{grant:'followup'})).status,204);
   child.send({approved:true});await until(()=>messages.find(m=>m.type==='claimed'));
   return {child,messages,id:pending.id};
  }
  const alpha=await start('alpha'),beta=await start('beta');
  await until(()=>alpha.messages.some(m=>m.type==='event-unavailable'));await until(()=>alpha.messages.some(m=>m.type==='event-retried'));
  const controls={...created.voice.connectorVoiceControls(),status:async()=>'',queue:async()=>{throw Error('Unexpected queue');}};
  const ask=text=>handleTranscript(Buffer.from(JSON.stringify({type:'transcript',text})),controls);
  assert.match(await ask('check session alpha on paired'),/alpha fixture progress/);
  assert.equal(await ask('tell session alpha on paired to check the tests'),'Response from alpha on paired: alpha fixture reply');
  await until(()=>alpha.messages.find(m=>m.type==='dropped'));
  await until(()=>alpha.messages.find(m=>m.type==='retried'));
  assert.deepEqual(alpha.messages.filter(m=>m.type==='accepted').map(({sessionId,message})=>({sessionId,message})),[{sessionId:'alpha-session',message:'check the tests'}]);
  assert.equal(beta.messages.filter(m=>m.type==='accepted').length,0);
  assert.match(await ask('check session alpha on paired'),/alpha fixture progress/);
  assert.equal((await post(`/api/pairing/${alpha.id}/revoke`,{})).status,204);
  await until(()=>alpha.messages.some(m=>m.type==='stopped')||alpha.child.exitCode!==null);
  assert.match(await ask('tell session alpha on paired to check the tests'),/No session named alpha/);
  assert.equal(alpha.messages.filter(m=>m.type==='accepted').length,1);assert.equal(beta.messages.filter(m=>m.type==='accepted').length,0);
  console.log('PASS: packed external SDK, owner pairing, scoped instruction/reply, lost acknowledgement and event retry, subsequent progress and revocation');
 }finally{
  for(const child of children)if(child.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}
  await io?.close();await server?.close();await db.close();
 }
})().catch(error=>{console.error(error.stack||error);process.exitCode=1;});

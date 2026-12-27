'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const https=require('node:https');
const {fork}=require('node:child_process');
const {randomBytes,randomUUID}=require('node:crypto');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');

test('loopback manager requires approval and returns private, correlated turns', {timeout:45000}, async t=>{
  const child=fork(path.join(__dirname,'start.cjs'),['--manager'],{silent:true});
  const exit=once(child,'exit');
  t.after(async()=>{if(child.connected)child.disconnect();await exit});
  child.stderr.pipe(process.stderr);
  const plugin=await new Promise((resolve,reject)=>{
    let lines='';
    child.stdout.on('data',data=>{
      lines+=data;
      const catalog=lines.match(/Temporary catalog: ([^\r\n]+)[\r\n]/)?.[1];
      if(catalog) resolve(path.join(catalog,'packages','fleet-connect'));
    });
    child.once('exit',()=>reject(Error('Service stopped')));
  });
  const {ownerOrigin:owner}=require(path.join(plugin,'dev-browser.json'));
  const {FLEET_DEVICE_ORIGIN:device,NODE_EXTRA_CA_CERTS:cert}=require(path.join(plugin,'mcp.json')).mcpServers['fleet-connect'].env;
  assert.equal(require(path.join(plugin,'mcp.json')).mcpServers['fleet-connect'].env.FLEET_REVIEW_SHARING,'1');
  const ca=fs.readFileSync(cert);
  const proof=randomBytes(32).toString('base64url');
  let cookie='';
  function call(origin,route,body,expected=200,headers={}){
    return new Promise((resolve,reject)=>{
      const q=https.request(origin+route,{ca,agent:false,method:body?'POST':'GET',
        headers:{'Content-Type':'application/json',...(origin===owner?{Origin:owner,Cookie:cookie}:{Authorization:'Bearer '+proof}),...headers}},r=>{
        let data='';
        r.on('data',b=>data+=b);
        r.on('end',()=>{
          try{
            assert.equal(r.statusCode,expected,route+' got '+r.statusCode);
            if(r.headers['set-cookie'])cookie=r.headers['set-cookie'][0].split(';')[0];
            resolve(r.headers['content-type']?.includes('application/json')?JSON.parse(data):data);
          }catch(err){reject(err)}
        });
      });
      q.on('error',reject);
      q.end(body?JSON.stringify(body):undefined);
    });
  }
  // Exercise the actual catalog setup without launching the operator's browser.
  const original=process.env.FLEET_REVIEW_SHARING;
  process.env.FLEET_REVIEW_SHARING='1';
  t.after(()=>{if(original===undefined)delete process.env.FLEET_REVIEW_SHARING;else process.env.FLEET_REVIEW_SHARING=original});
  const opened=Promise.withResolvers();
  const setup=require(path.join(plugin,'plugin-setup.cjs')).requestSetup({
    serviceOrigin:device,provider:'codex',mode:'existing',workspace:__dirname,sameTab:true,
    openBrowser:opened.resolve,fetcher:async()=>Response.json(await call(device,'/.well-known/voice-fleet')),
    signal:AbortSignal.timeout(5000),
  });
  const url=await Promise.race([opened.promise,setup.then(()=>assert.fail('Expected sharing review'))]);
  assert.match(await (await fetch(url)).text(),/name="shareAnswers" value="yes">/);
  const body=new URLSearchParams({action:'review',workspace:__dirname,alias:'lead',deviceOrigin:device,ownerOrigin:'',shareAnswers:'yes'});
  const submit=()=>fetch(url,{method:'POST',headers:{origin:new URL(url).origin},body});
  assert.equal((await submit()).status,200);
  body.set('action','confirm');body.set('ownerOrigin',owner);
  const handoff=submit();
  const settings=await setup;
  assert.ok(settings.shareAnswers);
  const page='/dev/manager',turn=page+'/turn';
  const scope={sessionId:'original-chat',generation:'first'};
  const {code,id}=await call(device,'/api/devices/start',{proof,bindings:[{provider:'codex',displayName:'lead',...scope}]},201);
  settings.approvalPage.open(owner+'/device?code='+code);
  assert.equal((await handoff).status,200);
  await call(owner,'/dev/preview',{code});
  await call(owner,page,undefined,401);
  await call(owner,turn,{},401);
  await call(owner,'/dev/approve',{id,code,grant:'followup'},204);
  assert.match(await call(owner,page),/manager.js/);
  const script=await call(owner,page+'.js');
  assert.match(script,/Choose a manager/);
  assert.match(script,/Manager settings/);
  assert.match(script,/Conversation/);
  assert.match(script,/\/dev\/manager\/turn/);
  assert.match(await call(owner,page+'.css'),/pairing-form/);
  const devicePath='/api/devices/'+id;
  const {bindings:[binding]}=await call(device,devicePath+'/claim',{});
  const base=devicePath+'/bindings/'+binding.id+'/';
  const poll=async()=>(await call(device,base+'poll-operations',scope)).request;
  await poll();
  await call(owner,'/api/manager',{version:null,bindings:[{id:binding.id,deviceId:id,...scope}]},204);
  const {version}=await call(owner,'/api/manager');
  const input={text:'Fleet, summarize your last task',requestId:randomUUID(),version};
  await call(owner,turn,input,403,{Origin:'https://wrong.invalid'});
  await call(owner,turn,{...input,text:'Fleet, check status'},422);
  await call(owner,turn,{...input,version:randomUUID()},409);
  for(const answer of ['First reply','Second reply',undefined]){
    const request={...input,requestId:randomUUID()};
    const response=call(owner,turn,request);
    for(const op of ['progress','followup']){
      let item;
      for(let attempt=0;attempt<50&&!item;attempt++){item=await poll();if(!item)await delay(20)}
      assert.equal(item?.op,op);
      const receipt=randomUUID();
      const result=op==='progress'?{...scope,state:'running',canFollowUp:true}:
        {...scope,requestId:receipt,idempotencyKey:item.idempotencyKey};
      await call(device,base+'result',{...scope,requestId:item.id,result});
      if(op==='followup'){
        assert.ok(item.managerVoice);
        await call(device,base+'finish-delegation',{...scope,receipt,answer});
      }
    }
    assert.equal((await response).reply,answer?'Manager lead: '+answer:'Manager lead replied without sharing the answer.');
    await call(owner,turn,request,409);
  }
  await call(owner,'/api/manager',{version,bindings:[]},204);
  await call(owner,turn,input,409);
});

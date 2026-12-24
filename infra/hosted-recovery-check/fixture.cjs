'use strict';
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const {pathToFileURL}=require('node:url');
const path=require('node:path'),fs=require('node:fs'),https=require('node:https'),net=require('node:net');
const {spawn,execFileSync}=require('node:child_process');
const src=process.env.ACCEPT_SRC,work=process.env.ACCEPT_WORK,req=createRequire(path.join(src,'apps/control/dist/main.js'));
const {dataUpdate,deliveryControl}=req('@fleet/voice/dist/index'),{WakeGate}=req('@fleet/core');
const {PGlite}=req('@electric-sql/pglite'),{migrate}=req('./database'),{HostedDevices}=req('./hosted-devices'),{HostedBrokers}=req('./hosted-broker'),{HostedEvents}=req('./hosted-events'),{HostedVoices}=req('./hosted-voice'),{createHostedHttp}=req('./hosted-http'),{createHostedOwnerVerifier}=req('./hosted-auth'),{handleTranscript}=req('@fleet/voice/dist/commands');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,ms=25000){const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await delay(100);}throw Error('Fixture timed out');}
async function port(){return new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const n=server.address().port;server.close(()=>resolve(n));});});}
function repository(name,value){const root=path.join(work,name);fs.mkdirSync(path.join(root,'src'),{recursive:true});fs.writeFileSync(path.join(root,'src/app.js'),`const value = ${value};\n`);const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'});git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('add','.');git('commit','-qm','fixture');return root;}
function value(root){return fs.readFileSync(path.join(root,'src/app.js'),'utf8');}
function verifyDiff(root){execFileSync('git',['diff','--check','--no-ext-diff','--no-textconv'],{cwd:root,stdio:'ignore'});execFileSync(process.execPath,['--check',path.join(root,'src/app.js')],{cwd:root,stdio:'ignore'});}
(async()=>{
 const jose=await import(pathToFileURL(req.resolve('jose')).href),keys=await jose.generateKeyPair('RS256'),issuer='https://fixture-issuer.invalid',audience='fixture-audience';
 const sign=subject=>new jose.SignJWT({type:'app',email:'fixture@example.invalid'}).setProtectedHeader({alg:'RS256'}).setIssuer(issuer).setAudience(audience).setSubject(subject).setExpirationTime('10m').sign(keys.privateKey);
 const owner={issuer,subject:'alice'},bob={issuer,subject:'bob'},token=await sign('alice'),ownerOrigin='https://127.0.0.1:'+await port(),deviceOrigin='https://127.0.0.1:'+await port();if(ownerOrigin===deviceOrigin)throw Error('Fixture ports collided');
 const db=new PGlite();let ownerServer,deviceServer,child,voices;
 try{
  await migrate(sql=>db.exec(sql));const store=new HostedDevices(db,ownerOrigin),brokers=new HostedBrokers(store),events=new HostedEvents(db);voices=new HostedVoices(brokers,events);const verify=createHostedOwnerVerifier({issuer,audience},keys.publicKey);
  const apps=createHostedHttp(store,verify,ownerOrigin,brokers,events),tls={key:fs.readFileSync(path.join(work,'key.pem')),cert:fs.readFileSync(path.join(work,'cert.pem'))};let authorizations=0;
  ownerServer=https.createServer(tls,apps.owner);deviceServer=https.createServer(tls,(request,response)=>{if(request.url.endsWith('/authorize'))authorizations++;apps.device(request,response);});
  await Promise.all([[ownerServer,ownerOrigin],[deviceServer,deviceOrigin]].map(([server,url])=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(Number(new URL(url).port),'127.0.0.1',resolve);})));
  const repoA=repository('project-a',0),repoB=repository('project-b',10),home=path.join(work,'home'),bin=path.join(work,'agent-package/package/cli.cjs');fs.mkdirSync(home,{recursive:true});let output='';
  const env={...process.env,HOME:home,PATH:path.join(work,'fake-bin')+':'+process.env.PATH,NODE_EXTRA_CA_CERTS:path.join(work,'cert.pem')};
  const launch=args=>{const proc=spawn(process.execPath,[bin,...args],{env,stdio:['ignore','pipe','pipe']});proc.stdout.on('data',data=>{output=(output+data).slice(-12000);});proc.stderr.on('data',data=>{output=(output+data).slice(-12000);});return proc;};
  const stop=async()=>{if(child&&child.exitCode===null&&!child.killed){const current=child;child=undefined;current.kill('SIGTERM');await new Promise(resolve=>current.once('exit',resolve));}};
  child=launch(['connect',deviceOrigin,ownerOrigin,'codex',repoA,'atlas','claude',repoB,'beta','--no-browser','--allow-edits','atlas','--allow-edits','beta']);
  const code=await until(()=>{if(child.exitCode!==null)throw Error('Agent exited before enrollment');return /Code: ([a-f0-9-]+)/.exec(output)?.[1];});
  const ownerRequest=async(route,body)=>{const response=await fetch(ownerOrigin+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',origin:ownerOrigin,'cf-access-jwt-assertion':token},...(body===undefined?{}:{body:JSON.stringify(body)})});return response;};
  const previewResponse=await ownerRequest('/api/devices/preview',{code});assert.equal(previewResponse.status,200);const preview=await previewResponse.json();assert.equal(preview.bindings.length,2);assert.equal((await ownerRequest('/api/devices/'+preview.id+'/approve',{grant:'followup'})).status,204);
  await until(()=>output.includes('Device connected.')||child.exitCode!==null);if(child.exitCode!==null)throw Error('Agent exited after enrollment');
  const rows=(await store.list(owner)).filter(row=>row.deviceId===preview.id),atlas=rows.find(row=>row.displayName==='atlas'),beta=rows.find(row=>row.displayName==='beta');assert.ok(atlas&&beta);
  const room=voices.room(owner),bobRoom=voices.room(bob),published=[];room.sessions.set('phone-alice',Date.now()+60000);bobRoom.sessions.set('phone-bob',Date.now()+60000);room.readyPhones.add('phone-alice');bobRoom.readyPhones.add('phone-bob');
  const fakeRoom={remoteParticipants:new Map([['phone-alice',{identity:'phone-alice'}],['phone-bob',{identity:'phone-bob'}]]),localParticipant:{async publishData(payload,options){published.push({data:JSON.parse(new TextDecoder().decode(payload)),targets:options.destination_identities});}}};
  const controls={queue:async()=>{},...room.statusVoiceControls(),...room.connectorVoiceControls(),...room.sessionVoiceControls(),prepareDigest:()=>room.prepareHostedDigest()};
  let interruptions=0;const gate=new WakeGate();const heard=async text=>{const command=gate.receive(text,'Fleet');if(command===null)return null;if(command==='')return 'Listening.';return handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text:command})),controls,async()=>{interruptions++;});};const speak=text=>heard('Fleet, '+text);
  assert.equal(await heard('unrelated conversation'),null);assert.equal(await heard('Fleet'),'Listening.');assert.equal(await heard('stop speaking'),null);assert.equal(interruptions,1,'stop must invoke the interruption callback');
  const bobProof=require('node:crypto').randomBytes(32).toString('base64url'),bobRequest=await store.start({proof:bobProof,bindings:[{provider:'codex',displayName:'private-bob',sessionId:'bob-session',generation:'bob-generation'}]});await store.preview(bob,bobRequest.code);await store.approve(bob,bobRequest.id,'followup');const bobClaim=await store.claim(bobRequest.id,bobProof),bobBinding=bobClaim.bindings[0];await events.record(bobRequest.id,bobBinding.id,bobProof,{sessionId:bobBinding.sessionId,generation:bobBinding.generation,id:'bob-start',kind:'started',occurredAt:new Date().toISOString()});
  const calls=()=>{const file=path.join(home,'provider-calls.log');return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).length:0;};
  const baselineCalls=calls();const unclear=await speak('tell the agent to make the change');assert.match(unclear,/choose|exact|session/i);await delay(500);assert.equal(calls(),baselineCalls);assert.equal(value(repoA),'const value = 0;\n');assert.equal(value(repoB),'const value = 10;\n');
  room.sessions.delete('phone-alice');
  const [voiceReply,typedResponse]=await Promise.all([speak('tell session atlas on paired to make the first change'),ownerRequest(`/api/devices/${beta.deviceId}/bindings/${beta.id}/instructions`,{sessionId:beta.sessionId,generation:beta.generation,instruction:'Make the first change',requestId:'beta-first'})]);assert.match(voiceReply,/accepted/i);assert.equal(typedResponse.status,200);assert.equal((await typedResponse.json()).status,'accepted');
  await until(()=>value(repoA)==='const value = 1;\n'&&value(repoB)==='const value = 11;\n',45000);verifyDiff(repoA);verifyDiff(repoB);await until(async()=>(await events.pending(owner)).filter(event=>event.kind==='completed').length>=2,30000);
  assert.ok(authorizations>=4,'writes must recheck proof-bound grants');
  await room.deliverPairedEvents(fakeRoom);assert.equal(published.length,0,'disconnected owner must not consume events');
  room.sessions.set('phone-alice',Date.now()+60000);
  const replay=await ownerRequest(`/api/devices/${beta.deviceId}/bindings/${beta.id}/instructions`,{sessionId:beta.sessionId,generation:beta.generation,instruction:'Make the first change',requestId:'beta-first'});assert.equal(replay.status,409,'lost response must not permit replay');await delay(300);assert.equal(value(repoB),'const value = 11;\n');
  const overall=await speak('check status');assert.match(overall,/atlas/i);assert.match(overall,/beta/i);assert.doesNotMatch(overall,/private-bob/i);assert.match(await speak('check session atlas on paired'),/Git diff check passed/i);
  await room.deliverPairedEvents(fakeRoom);const ownerMessages=published.slice();assert(ownerMessages.length>=2,'completion must be delivered proactively');assert(ownerMessages.every(x=>x.targets.length===1&&x.targets[0]==='phone-alice'));for(const alias of ['atlas','beta'])assert(ownerMessages.some(x=>x.data.text==='Session '+alias+' on paired finished. Git diff and JavaScript syntax checks passed.'),'completion must announce checks for the correct session');assert(ownerMessages.every(x=>!/(?:private-bob|src\/app\.js|const value|project-a)/i.test(x.data.text)));await room.deliverPairedEvents(fakeRoom);assert.equal(published.length,ownerMessages.length,'delivered event must not repeat');
  await bobRoom.deliverPairedEvents(fakeRoom);const bobMessages=published.slice(ownerMessages.length);assert.equal(bobMessages.length,1);assert.deepEqual(bobMessages[0].targets,['phone-bob']);assert.match(bobMessages[0].data.text,/private-bob/i);
  const sendControl=async(action,identity)=>{const delivery=deliveryControl(controls);try{const result=await dataUpdate(new TextEncoder().encode(action),identity,id=>room.authorized(id),delivery.control);if(result)await delivery.delivered();return result;}finally{await delivery.failed();}};
  assert.equal(await sendControl('snooze','phone-bob'),null,'another owner cannot use this room controls');assert.match((await sendControl('snooze','phone-alice')).text,/paused/i);
  await stop();output='';child=launch(['run']);await delay(2500);if(child.exitCode!==null)throw Error('Agent failed to reconnect');
  assert.match(await speak('tell session atlas on paired to make a correction'),/accepted/i);await until(()=>value(repoA)==='const value = 2;\n',30000);assert.equal(value(repoB),'const value = 11;\n');verifyDiff(repoA);verifyDiff(repoB);await until(async()=>(await events.pending(owner)).some(event=>event.alias==='atlas'&&event.kind==='completed'),30000);const beforeSnoozed=published.length;await room.deliverPairedEvents(fakeRoom);assert.equal(published.length,beforeSnoozed,'snoozed completion must wait');const digest=await sendControl('digest','phone-alice');assert.equal(digest.identity,'phone-alice');assert.equal(digest.text,'Session atlas on paired finished. Git diff and JavaScript syntax checks passed.');assert.doesNotMatch(digest.text,/private-bob|src\/app\.js|const value/i);assert.match((await sendControl('digest','phone-alice')).text,/no pending/i);
  const localState=require(path.join(work,'agent-package/package/state.cjs')).load(path.join(home,'.fleet-connect/device.json'));
  const emit=async(id,kind,result)=>events.record(atlas.deviceId,atlas.id,localState.proof,{sessionId:atlas.sessionId,generation:atlas.generation,id,kind,result,occurredAt:new Date().toISOString()});
  assert.equal((await emit('fixture-failed','failed','edit_unavailable')).inserted,true);assert.equal((await emit('fixture-failed','failed','edit_unavailable')).inserted,false);assert.equal((await sendControl('digest','phone-alice')).text,'Session atlas on paired failed. The task or its checks did not complete.');
  assert.equal((await emit('fixture-checked','completed','edit_checked')).inserted,true);assert.equal((await sendControl('digest','phone-alice')).text,'Session atlas on paired finished. The Git diff check passed.');
  // Simulate a failed digest publication, then recreate the server's voice objects on the same DB.
  assert.equal((await emit('digest-recovery','completed','edit_checked')).inserted,true);
  const failedDelivery=deliveryControl(controls);
  const unsent=await dataUpdate(new TextEncoder().encode('digest'),'phone-alice',id=>room.authorized(id),failedDelivery.control);
  assert.match(unsent.text,/Git diff check passed/);
  await failedDelivery.failed();
  const restarted=new HostedVoices(brokers,new HostedEvents(db));
  try {
    const restartedRoom=restarted.room(owner),newControls={queue:async()=>{},...restartedRoom.statusVoiceControls(),prepareDigest:()=>restartedRoom.prepareHostedDigest()};
    restartedRoom.sessions.set('phone-alice',Date.now()+60000);
    const retry=deliveryControl(newControls),delivered=await dataUpdate(new TextEncoder().encode('digest'),'phone-alice',id=>restartedRoom.authorized(id),retry.control);
    assert.equal(delivered.text,unsent.text);await retry.delivered();
    const again=deliveryControl(newControls),empty=await dataUpdate(new TextEncoder().encode('digest'),'phone-alice',id=>restartedRoom.authorized(id),again.control);
    assert.match(empty.text,/no pending/i);await again.delivered();
  } finally { await restarted.close(); }
  // Remaining checks are exercised against the same server and exact claimed binding.
  const statusUrl=`/api/devices/${atlas.deviceId}/bindings/${atlas.id}/status?`+new URLSearchParams({sessionId:atlas.sessionId,generation:atlas.generation});
  const statusResponse=await ownerRequest(statusUrl);assert.equal(statusResponse.status,200);const status=await statusResponse.json();assert.equal(status.sessionId,atlas.sessionId);assert.equal(status.generation,atlas.generation);
  const statusText=JSON.stringify(status);assert.match(statusText,/Git diff check passed/i);assert.match(statusText,/JavaScript syntax checked/i);assert.doesNotMatch(statusText,/src\/app\.js|const value|project-a/i);
  // Terminate the packaged connector while its edit is on disk but the check is paused.
  fs.writeFileSync(path.join(work,'pause-edit'),'');
  assert.match(await speak('tell session atlas on paired to make one more change'),/accepted/i);
  await until(()=>fs.existsSync(path.join(work,'edit-paused')),30000);
  assert.equal(value(repoA),'const value = 3;\n');
  const crashed=child;child=undefined;crashed.kill('SIGKILL');await new Promise(resolve=>crashed.once('exit',resolve));
  const afterCrashCalls=calls();output='';child=launch(['run']);
  await until(async()=>/unknown/i.test(await speak('check session atlas on paired')),30000);
  assert.match(await speak('tell session atlas on paired to make another change'),/disabled|waiting/i);
  await delay(500);assert.equal(calls(),afterCrashCalls,'an uncertain edit must not execute again');
  assert.equal(value(repoA),'const value = 3;\n');
  const beforeDuplicate=calls();const duplicateProof=require('node:crypto').randomBytes(32).toString('base64url');const duplicate=await store.start({proof:duplicateProof,bindings:[{provider:'codex',displayName:'atlas',sessionId:'duplicate-session',generation:'duplicate-generation'}]});await store.preview(owner,duplicate.code);await store.approve(owner,duplicate.id,'followup');await store.claim(duplicate.id,duplicateProof);
  assert.match(await speak('tell session atlas on paired to make a change'),/ambiguous|more than one/i);await delay(500);assert.equal(calls(),beforeDuplicate);assert.equal(value(repoA),'const value = 3;\n');assert.equal(value(repoB),'const value = 11;\n');await store.revokeDevice(owner,duplicate.id);
  const readonlyProof=require('node:crypto').randomBytes(32).toString('base64url');const readonly=await store.start({proof:readonlyProof,bindings:[{provider:'codex',displayName:'readonly',sessionId:'read-session',generation:'read-generation'}]});await store.preview(owner,readonly.code);await store.approve(owner,readonly.id,'read');await store.claim(readonly.id,readonlyProof);
  const beforeReadonly=calls();assert.match(await speak('tell session readonly on paired to make a change'),/disabled|read.only/i);await delay(500);assert.equal(calls(),beforeReadonly);assert.equal(value(repoA),'const value = 3;\n');assert.equal(value(repoB),'const value = 11;\n');
  assert.equal((await emit('revoke-pending','completed','edit_checked')).inserted,true);
  const bobToken=await sign('bob');const foreign=await fetch(ownerOrigin+`/api/devices/${atlas.deviceId}/bindings/${atlas.id}/instructions`,{method:'POST',headers:{'content-type':'application/json',origin:ownerOrigin,'cf-access-jwt-assertion':bobToken},body:JSON.stringify({sessionId:atlas.sessionId,generation:atlas.generation,instruction:'Wrong owner',requestId:'wrong-owner'})});assert.equal(foreign.status,409);
  await ownerRequest('/api/devices/'+preview.id+'/revoke',{});await until(()=>child.exitCode!==null,20000);
  assert.equal((await events.pending(owner)).some(event=>event.alias==='atlas'),false,'revocation hides pending updates');
  console.log('PASS: reconnect delivery, failed digest recovery, duplicate request, interrupted edit, wrong-owner isolation and revocation');
 }finally{if(child&&child.exitCode===null&&!child.killed){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}await voices?.close();for(const server of [ownerServer,deviceServer])if(server)await new Promise(resolve=>server.close(resolve));await db.close();}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});

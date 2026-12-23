'use strict';
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const {pathToFileURL}=require('node:url');
const path=require('node:path'),fs=require('node:fs'),https=require('node:https'),net=require('node:net');
const {spawn,execFileSync}=require('node:child_process');
const src=process.env.ACCEPT_SRC,work=process.env.ACCEPT_WORK,req=createRequire(path.join(src,'apps/control/dist/main.js'));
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
 const owner={issuer,subject:'alice'},token=await sign('alice'),ownerOrigin='https://127.0.0.1:'+await port(),deviceOrigin='https://127.0.0.1:'+await port();if(ownerOrigin===deviceOrigin)throw Error('Fixture ports collided');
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
  const room=voices.room(owner);const controls={status:async()=>'',queue:async()=>{},...room.connectorVoiceControls(),...room.sessionVoiceControls()};const speak=text=>handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text})),controls);
  const calls=()=>{const file=path.join(home,'provider-calls.log');return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).length:0;};
  const baselineCalls=calls();const unclear=await speak('tell the agent to make the change');assert.match(unclear,/choose|exact|session/i);await delay(500);assert.equal(calls(),baselineCalls);assert.equal(value(repoA),'const value = 0;\n');assert.equal(value(repoB),'const value = 10;\n');
  const [voiceReply,typedResponse]=await Promise.all([speak('tell session atlas on paired to make the first change'),ownerRequest(`/api/devices/${beta.deviceId}/bindings/${beta.id}/instructions`,{sessionId:beta.sessionId,generation:beta.generation,instruction:'Make the first change',requestId:'beta-first'})]);assert.match(voiceReply,/accepted/i);assert.equal(typedResponse.status,200);assert.equal((await typedResponse.json()).status,'accepted');
  await until(()=>value(repoA)==='const value = 1;\n'&&value(repoB)==='const value = 11;\n',45000);verifyDiff(repoA);verifyDiff(repoB);await until(async()=>(await events.pending(owner)).filter(event=>event.kind==='completed').length>=2,30000);
  assert.ok(authorizations>=4,'writes must recheck proof-bound grants');
  await stop();output='';child=launch(['run']);await delay(2500);if(child.exitCode!==null)throw Error('Agent failed to reconnect');
  assert.match(await speak('tell session atlas on paired to make a correction'),/accepted/i);await until(()=>value(repoA)==='const value = 2;\n',30000);assert.equal(value(repoB),'const value = 11;\n');verifyDiff(repoA);verifyDiff(repoB);await until(async()=>(await events.pending(owner)).filter(event=>event.kind==='completed').length>=3,30000);
  // Remaining checks are exercised against the same server and exact claimed binding.
  const statusUrl=`/api/devices/${atlas.deviceId}/bindings/${atlas.id}/status?`+new URLSearchParams({sessionId:atlas.sessionId,generation:atlas.generation});
  const statusResponse=await ownerRequest(statusUrl);assert.equal(statusResponse.status,200);const status=await statusResponse.json();assert.equal(status.sessionId,atlas.sessionId);assert.equal(status.generation,atlas.generation);
  const statusText=JSON.stringify(status);assert.match(statusText,/Git diff check passed/i);assert.match(statusText,/JavaScript syntax checked/i);assert.doesNotMatch(statusText,/src\/app\.js|const value|project-a/i);
  const beforeDuplicate=calls();const duplicateProof=require('node:crypto').randomBytes(32).toString('base64url');const duplicate=await store.start({proof:duplicateProof,bindings:[{provider:'codex',displayName:'atlas',sessionId:'duplicate-session',generation:'duplicate-generation'}]});await store.preview(owner,duplicate.code);await store.approve(owner,duplicate.id,'followup');await store.claim(duplicate.id,duplicateProof);
  assert.match(await speak('tell session atlas on paired to make a change'),/ambiguous|more than one/i);await delay(500);assert.equal(calls(),beforeDuplicate);assert.equal(value(repoA),'const value = 2;\n');assert.equal(value(repoB),'const value = 11;\n');await store.revokeDevice(owner,duplicate.id);
  const readonlyProof=require('node:crypto').randomBytes(32).toString('base64url');const readonly=await store.start({proof:readonlyProof,bindings:[{provider:'codex',displayName:'readonly',sessionId:'read-session',generation:'read-generation'}]});await store.preview(owner,readonly.code);await store.approve(owner,readonly.id,'read');await store.claim(readonly.id,readonlyProof);
  const beforeReadonly=calls();assert.match(await speak('tell session readonly on paired to make a change'),/disabled|read.only/i);await delay(500);assert.equal(calls(),beforeReadonly);assert.equal(value(repoA),'const value = 2;\n');assert.equal(value(repoB),'const value = 11;\n');
  await ownerRequest('/api/devices/'+preview.id+'/revoke',{});await until(()=>child.exitCode!==null,20000);console.log('PASS: packaged connector, two isolated projects, targeted correction, reconnect, ambiguity, read-only denial and checks');
 }finally{if(child&&child.exitCode===null&&!child.killed){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}await voices?.close();for(const server of [ownerServer,deviceServer])if(server)await new Promise(resolve=>server.close(resolve));await db.close();}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});

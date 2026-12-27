'use strict';
// Operator-only rehearsal. No microphones, live models, real profiles, or workspace changes outside the fixture.
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {execFileSync}=require('node:child_process');
const {randomBytes,randomUUID}=require('node:crypto');
const {once}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const control=require('node:module').createRequire(path.resolve(__dirname,'../../apps/control/package.json'));
const {PGlite}=control('@electric-sql/pglite');
const {migrate}=control('./dist/database');
const {HostedDevices}=control('./dist/hosted-devices');
const {HostedBrokers}=control('./dist/hosted-broker');
const {HostedVoices}=control('./dist/hosted-voice');
const {HostedEvents}=control('./dist/hosted-events');
const {createHostedHttp}=control('./dist/hosted-http');
const {WakeGate}=control('@fleet/core');
const {ManualCommand}=control('@fleet/voice/dist/manual-command');
const {handleTranscript}=control('@fleet/voice/dist/commands');
const {stream,launchFor}=require('../check-connect-session/edits.cjs');
const {execute}=require('../../packages/fleet-connect/session.cjs');
const {runOnce,post,markInterrupted}=require('../../packages/fleet-connect/cli.cjs');
const {load,store}=require('../../packages/fleet-connect/state.cjs');
const {recognize}=require('./run.cjs');
const {createSpeechService,validSpeechWav}=control('./dist/speech');
const audio=process.argv.includes('--speech');
const first=/set the value to (?:two|2)\b/i,correct=/correct the value to (?:three|3)\b/i;

const local=server=>'http://127.0.0.1:'+server.address().port;
function repository(root,alias){
  const cwd=path.join(root,alias);
  fs.mkdirSync(cwd);
  const env={GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  for(const key of ['PATH','SYSTEMROOT','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];
  const git=(...args)=>execFileSync('git',['-c','core.autocrlf=false',...args],{cwd,env,windowsHide:true,encoding:'utf8'});
  const file=path.join(cwd,'app.js');
  git('init','-q');
  fs.writeFileSync(file,'const value = 1;\n');
  git('add','app.js');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','baseline');
  return {cwd,file,git,read:()=>fs.readFileSync(file,'utf8')};
}
async function exercise(provider){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fleet-manager-edit-')));
  const db=new PGlite(),owner={issuer:'https://fixture.invalid',subject:'fixture'};
  const devices=new HostedDevices(db,'https://owner.invalid'),brokers=new HostedBrokers(devices,30000);
  const events=new HostedEvents(db),voices=new HostedVoices(brokers,events);
  const auth=randomBytes(32).toString('base64url');
  const verify=async token=>{assert.equal(token,auth);return owner;};
  const apps=createHostedHttp(devices,verify,'https://owner.invalid',brokers,events,undefined,voices,
    undefined,undefined,undefined,createSpeechService(audio));
  const web=apps.owner.listen(0,'127.0.0.1');
  const synthesize=async text=>{
    const response=await fetch(local(web)+'/api/voice/speech',{method:'POST',redirect:'error',signal:AbortSignal.timeout(32000),
      headers:{'Content-Type':'application/json',Origin:'https://owner.invalid','Cf-Access-Jwt-Assertion':auth},body:JSON.stringify({text})});
    assert.equal(response.status,200);
    const wav=Buffer.from(await response.arrayBuffer());
    assert.ok(validSpeechWav(wav)&&wav.length>48044,'Expected at least one second of speech');
    return wav;
  };
  const requests=[],received=[],turns=[];
  const api=apps.device.listen(0,'127.0.0.1');
  const mock=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req){body+=chunk;if(body.length>2000000)return res.writeHead(413).end();}
    if(req.url.includes('count_tokens'))return res.end('{"input_tokens":10}');
    if(!body.includes('fleet.workspace-edits.v1'))return res.writeHead(400).end();
    const correction=correct.test(body);
    requests.push({first:first.test(body),correction});
    const before=correction?'value = 2':'value = 1',after=correction?'value = 3':'value = 2';
    stream(res,provider==='claude',JSON.stringify({type:'fleet.workspace-edits.v1',changes:[{path:'app.js',before,after}]}));
  }).listen(0,'127.0.0.1');
  try{
    await Promise.all([once(api,'listening'),once(mock,'listening'),once(web,'listening')]);
    await migrate(sql=>db.exec(sql));
    const home=path.join(root,'home');
    fs.mkdirSync(home);
    const launch=launchFor(provider,home,local(mock));
    const atlas=repository(root,'atlas'),other=repository(root,'other');
    const pair=async(displayName,workspace,allowEdits)=>{
      const proof=randomBytes(32).toString('base64url'),sessionId=randomUUID(),generation=randomUUID();
      const start=await devices.start({proof,bindings:[{provider,sessionId,generation,displayName}]});
      await devices.preview(owner,start.code);
      await devices.approve(owner,start.id,'followup');
      const {bindings:[binding]}=await devices.claim(start.id,proof);
      const file=path.join(root,displayName+'.json');
      store(file,{id:start.id,origin:'https://device.invalid',proof,bindings:[{...binding,shareAnswers:true,workspace,allowEdits}]},{create:true});
      const snapshot={id:binding.id,deviceId:start.id,sessionId,generation};
      const pulse=()=>brokers.poll(start.id,binding.id,proof,sessionId,generation);
      await pulse();
      return {snapshot,file,pulse,member:()=>load(file).bindings[0]};
    };
    const lead=await pair('lead',root,false),child=await pair('atlas',atlas.cwd,true);
    await pair('other',other.cwd,false);
    await devices.setManager(owner,null,[lead.snapshot,child.snapshot]);
    const room=voices.room(owner),phone='phone',remoteParticipants=new Map();
    room.connection=Promise.resolve({remoteParticipants,disconnect:async()=>{},localParticipant:{
      publishData:async(payload,options)=>{
        const response=JSON.parse(Buffer.from(payload).toString());
        assert.deepEqual(options.destination_identities,[phone]);
        assert.equal(response.type,'response');
        received.push(response.text);
      }}});
    async function connect(){
      remoteParticipants.set(phone,{identity:phone});
      room.sessions.set(phone,Date.now()+600000);
      room.readyPhones.add(phone);
      room.managerVersions.set(phone,(await devices.manager(owner)).version);
      assert.equal(await lead.pulse(),null);
    }
    const transport=(origin,route,body,proof)=>post(origin,route,body,proof,(url,init)=>{
      assert.equal(url.origin,'https://device.invalid');
      return fetch(local(api)+url.pathname,init);
    });
    // A manager in this test may only delegate. Never allow fallback to an unconfigured provider.
    async function send(origin,route,body,proof){
      const reply=await transport(origin,route,body,proof);
      if(reply.request?.managerVoice){
        assert.match(reply.request.message,/^ask (atlas|other) to [a-z0-9 ]+[.!?]?$/i);
        turns.push(reply.request);
      }
      return reply;
    }
    const runChild=(member,item,persist,_spawn,guard,resolver,edit)=>{
      assert.equal(member.workspace,atlas.cwd);
      return execute(member,item,persist,launch,guard,resolver,edit);
    };
    const broker=brokers.broker(owner);
    const pending=actor=>Array.from(broker.pending.values()).some(p=>!p.delivered&&p.binding.id===actor.snapshot.id);
    async function ask(text,spoken=false){
      const n=received.length;
      const input=spoken?await recognize('Fleet, '+text+'.',synthesize):'Fleet, '+text;
      const voice=new ManualCommand().resolve(input,new WakeGate(),'Fleet',true);
      assert.ok(voice.manager && voice.command);
      if(spoken){
        assert.match(voice.command,/^ask atlas to /i);
        assert.match(voice.command,n?correct:first);
      }
      assert.equal(await lead.pulse(),null);
      const controls={...room.managerControls(),...room.statusVoiceControls(),queue:async()=>assert.fail('unexpected job')};
      const ack=handleTranscript(Buffer.from(JSON.stringify({type:'transcript',text:voice.command})),controls,undefined,phone,true);
      const deadline=Date.now()+150000;
      while(received.length===n){
        if(Date.now()>=deadline)throw Error('Manager did not reply');
        if(pending(lead))await runOnce(lead.file,lead.snapshot.id,send,undefined,undefined,true);
        else if(pending(child))await runOnce(child.file,child.snapshot.id,send,runChild);
        else await sleep(25);
      }
      assert.match(await ack,/accepted by manager lead/i);
      assert.equal(received.length,n+1);
      return received[n];
    }
    let firstSession;
    await connect();
    for(const [i,message] of ['ask atlas to set the value to two','ask atlas to correct the value to three'].entries()){
      const answer=await ask(message,audio);
      assert.equal(answer,'Manager lead: atlas: Updated one file. Git diff check passed. JavaScript syntax checked for one file.');
      assert.equal(atlas.read(),'const value = '+(i+2)+';\n');
      atlas.git('diff','--check');
      execFileSync(process.execPath,['--check',atlas.file],{windowsHide:true});
      assert.equal(other.git('status','--porcelain'),'');
      assert.equal(requests.length,i+1);
      assert.equal(requests[i].first,true);
      assert.equal(requests[i].correction,Boolean(i));
      if(audio){
        const heard=await recognize(answer,synthesize);
        assert.match(heard,/updated (?:one|1) file/i);
        assert.match(heard,/diff check passed/i);
        assert.match(heard,/java\s*script syntax/i);
        console.log('PASS Kokoro and Whisper confirmed the returned file count and check summary.');
      }
      const member=child.member();
      assert.equal(member.turnState,'completed');
      assert.ok(member.providerId && member.workspaceOwnership['app.js']);
      if(!i)firstSession=member.providerId;
      else assert.equal(member.providerId,firstSession);
      console.log('PASS '+provider+' manager turn '+(i+1)+' changed only the intended file and returned Git and JavaScript check status.');
      if(!i){
        remoteParticipants.delete(phone);
        room.readyPhones.delete(phone);
        markInterrupted(lead.file);markInterrupted(child.file);
        await connect();
        // Redelivery of the same operation after reconnect must not make another model call.
        await runOnce(lead.file,lead.snapshot.id,async(_origin,route)=>{
          assert.ok(route.endsWith('/poll-operations'));
          return {request:turns[0]};
        },undefined,undefined,true);
        assert.equal(Object.keys(lead.member().requests).length,1);
      }
    }
    assert.match(await ask('ask other to check the value'),/uniquely named approved agent/);
    await devices.revokeDevice(owner,child.snapshot.deviceId);
    assert.equal(await devices.manager(owner),null);
    assert.match(await room.managerControls().managerInstruction(phone,'ask atlas to change it again'),/unavailable/i);
    assert.equal(await devices.authorize(child.snapshot.deviceId,child.snapshot.id,load(child.file).proof,child.snapshot.sessionId,child.snapshot.generation),null);
    assert.equal(requests.length,2);
    assert.equal(atlas.read(),'const value = 3;\n');
    assert.equal(other.read(),'const value = 1;\n');
    console.log('PASS '+provider+' preserved provider history, blocked replay and refused unapproved and revoked targets.');
  }finally{
    await voices.close();
    for(const s of [web,api,mock]){s.close();s.closeAllConnections();}
    await db.close();
    fs.rmSync(root,{force:true,recursive:true,maxRetries:20,retryDelay:200});
  }
}
const providers=process.argv.slice(2).filter(name=>name!=='--speech');
(async()=>{
  for(const name of providers)assert.ok(['claude','codex'].includes(name));
  const stop=audio?await require('../dev-signin/speech.cjs').startVoice():undefined;
  try{
    for(const provider of providers.length?providers:['codex','claude'])await exercise(provider);
  }finally{await stop?.();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});

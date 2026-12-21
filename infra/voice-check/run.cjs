// Offline WebRTC integration. No microphone, provider credentials, or real queue.
const { createRequire } = require('node:module');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { resolve, join } = require('node:path');
const { readFileSync } = require('node:fs');
const {mkdir,mkdtemp,writeFile,readdir,rm}=require('node:fs/promises');
const {execFileSync}=require('node:child_process');
const { randomBytes } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const assert = require('node:assert/strict');
const control = createRequire(resolve('apps/control/package.json'));
const rtc = createRequire(resolve('apps/voice/package.json'))('@livekit/rtc-node');
const { PGlite } = control('@electric-sql/pglite');
const { JobStore } = control('./dist/jobs');
const { migrate } = control('./dist/database');
const { VoiceRoom } = control('./dist/voice-room');
const { runNext } = control('./dist/supervisor');
const { openSession } = control('./dist/runner');
const dir = resolve('artifacts/rtc-check');
const children = [];
const loopback = '127.0.0.1';
const key = randomBytes(24).toString('hex');

async function launch(exe,args,port,extra={}) {
  const child = spawn(join(dir,exe),args,{cwd:dir,windowsHide:true,
    env:{PATH:process.env.PATH,SYSTEMROOT:process.env.SYSTEMROOT,...extra},stdio:['ignore','ignore','pipe']});
  child.stderr.on('data',chunk=>{
    for (const line of chunk.toString().split('\n')) {
      if (/warn|error|fail|disconnect|leaving|icecandidate/i.test(line)) console.error(line.replaceAll(key,'[redacted]').slice(0,360));
    }
  });
  children.push(child);
  await once(child,'spawn');
  for(let n=0;n<100;n++) {
    if(child.exitCode!==null) throw Error(exe+' failed to start');
    try {
      const response = await fetch('http://'+loopback+':'+port+'/',{signal:AbortSignal.timeout(500)});
      await response.body?.cancel();
      return;
    } catch { await sleep(100); }
  }
  throw Error(exe+' unavailable');
}

async function run() {
  const provider=process.argv[2];
  const projectSteer=process.env.FLEET_TEST_PROJECT_STEERING==='1';
  if (projectSteer && provider) throw Error('Project speech fixture uses the offline fixture worker only');
  if (projectSteer) process.env.FLEET_PROJECTS='atlas';
  if(provider){
    assert.ok(['claude','codex'].includes(provider));
    assert.equal(process.env.PGHOST,'127.0.0.1');
    assert.equal(process.env.PGDATABASE,'fleet_ci');
  }
  const db = provider ? new (control('pg').Client)() : new PGlite();
  const phone = new rtc.Room();
  const store = new JobStore(db);
  let server,app,io,root;
  let source;
  const workers=[];
  let release;
  const hold=new Promise(resolve=>{ release=resolve; });
  try {
    if (provider) await db.connect();
    if (provider || projectSteer) {
      await migrate(sql=>provider ? db.query(sql) : db.exec(sql));
      root=await mkdtemp(join(dir,'test-repo-'));
      const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'ignore'});
      git('init','-b','main');
      await writeFile(join(root,'readme.txt'),'offline integration\n');
      git('add','readme.txt');
      git('-c','user.name=Local test','-c','user.email=fixture@example.invalid','commit','-m','baseline');
      Object.assign(process.env,{FLEET_REPOSITORY:root,FLEET_BASE:'main',FLEET_ARTIFACT_DIR:join(root,'results')});
      const atlas=join(root,'atlas');
      await mkdir(atlas);
      git('-C',atlas,'init','-b','develop');
      await writeFile(join(atlas,'atlas.txt'),'separate project\n');
      git('-C',atlas,'add','atlas.txt');
      git('-C',atlas,'-c','user.name=Local test','-c','user.email=fixture@example.invalid','commit','-m','atlas');
      process.env.FLEET_PROJECTS='atlas';
      process.env.FLEET_REPOSITORIES_JSON=JSON.stringify({atlas:{remote:atlas,base:'develop'}});
    } else await migrate(sql=>db.exec(sql));
    const ws = 'ws://127.0.0.1:17880';
    const echo=process.env.FLEET_TEST_ECHO==='1';
    Object.assign(process.env,{FLEET_AUDIO_DEBUG:'1',LIVEKIT_API_KEY:'localtest',LIVEKIT_API_SECRET:key,
      LIVEKIT_URL:'wss://127.0.0.1:17880',LIVEKIT_INTERNAL_URL:ws,FLEET_LOCAL_STT:'1',FLEET_WAKE_PHRASE:echo?'Echo Fleet':'Fleet'});
    const lan=Object.values(require('node:os').networkInterfaces()).flat().find(a=>a.family==='IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address));
    assert.ok(lan,'A private network interface is required for WebRTC');
    await launch('livekit-server.exe',['--bind',loopback,'--node-ip',lan.address,'--port','17880',
      '--config-body','rtc:\n  udp_port: 17882\n  ips:\n    includes: ["'+lan.address+'/32"]'],17880,{LIVEKIT_KEYS:'localtest: '+key});
    await launch('Release/whisper-server.exe',['--host',loopback,'--port','8080','-m','ggml-base.en.bin','-l','en',
      '-t',process.env.FLEET_TEST_THREADS || '4'],8080);
    const transcribe=createRequire(resolve('apps/voice/package.json'))('./dist/audio').transcribe;
    const pcm=readFileSync(join(dir,echo?'echo-status.pcm':'status.pcm'));
    console.log('Speech baseline:',await transcribe(new Int16Array(pcm.buffer,pcm.byteOffset,pcm.length/2)));
    const request=global.fetch;
    global.fetch=async (...args)=>{
      const response=await request(...args);
      if(args[0]==='http://127.0.0.1:8080/inference') console.log('Synthetic RTC transcript:',(await response.clone().json()).text);
      return response;
    };
    const replies=[];
    const starts=[];
    const proactive=[];
    const arrivals=[];
    phone.on(rtc.RoomEvent.DataReceived,(bytes,peer)=>{
      if(peer?.identity==='voice-agent') {
        const packet=JSON.parse(Buffer.from(bytes).toString());
        if(packet.type==='started'){ starts.push(packet.task); return; }
        if(packet.proactive) proactive.push(packet.text);
        arrivals.push(performance.now());
        replies.push(packet.type==='interrupt' ? '[interrupt]' : packet.text);
      }
    });
    const manual = process.env.FLEET_TEST_HANDS_FREE !== '1';
    let token;
    if(provider){
      const {createApp}=control('./dist/main');
      const identity='fixture.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+300})).toString('base64url')+'.'+randomBytes(16).toString('hex');
      ({app,io}=await createApp(store,async value=>{assert.equal(value,identity);return 'local@example.invalid';}));
      await app.listen(0,loopback);
      const endpoint=await app.getUrl()+'/api/voice/token';
      const issue=auth=>fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',...auth},body:JSON.stringify({tapOnly:manual})});
      assert.equal((await issue({})).status,401);
      const response=await issue({'Cf-Access-Jwt-Assertion':identity});
      assert.ok(response.ok);
      token=(await response.json()).token;
    } else {
      server=new VoiceRoom(store,()=>{});
      token=(await server.issue(manual)).token;
    }
    await phone.connect(ws,token,{autoSubscribe:false,dynacast:false});
    source = new rtc.AudioSource(16000,1,100);
    const track = rtc.LocalAudioTrack.createAudioTrack('synthetic',source);
    await phone.localParticipant.publishTrack(track,new rtc.TrackPublishOptions({source:rtc.TrackSource.SOURCE_MICROPHONE}));
    await sleep(1000);
    for(const [file,expected] of [['status',/No jobs/],['interrupt',/^\[interrupt\]$/],['queue',/Task 1 queued/],['parallel',/Task 2 queued/],[projectSteer?'projectsteer':'steer',projectSteer?/Instruction sent to task 2 for project atlas\./:/Instruction sent to task 1\./]]) {
      const sample=(provider || projectSteer) && file==='parallel' ? 'named' : file;
      const raw=readFileSync(join(dir,(echo?'echo-':'')+sample+'.pcm'));
      let end=raw.length;
      while (end>0 && Math.abs(raw.readInt16LE(end-2))<200) end-=2;
      const audio=raw.subarray(0,end);
      const start=replies.length;
      for(let i=0;i<audio.length;i+=640) {
        const pcm=new Int16Array(320);
        audio.copy(Buffer.from(pcm.buffer),0,i,i+640);
        await source.captureFrame(new rtc.AudioFrame(pcm,16000,1,320));
      }
      await source.waitForPlayout();
      // WebRTC media and data have independent transport delays.
      if (manual) await sleep(150);
      const sent=performance.now();
      if (manual) await phone.localParticipant.publishData(Buffer.from('commit'),{reliable:true});
      else for (let n=0;n<32;n++) await source.captureFrame(new rtc.AudioFrame(new Int16Array(320),16000,1,320));
      // A wake phrase followed by a pause may produce a separate acknowledgement.
      let index=start;
      for(let i=0;i<400;i++) {
        if (!manual && replies[start]==='Listening.') index=start+1;
        if (replies[index]) break;
        await sleep(25);
      }
      assert.match(replies[index] || '',expected);
      assert.ok(arrivals[index]>=sent,'Task executed before the end of speech');
      console.log(file,Math.round(arrivals[index]-sent)+' ms from '+(manual?'commit':'trimmed sample end')+' to data response',replies[index]);
      if (file==='queue' || file==='parallel') {
        // Keep both workspaces live until the targeted spoken correction arrives.
        workers.push(runNext(store,provider||(projectSteer?'codex':'fixture'),()=>{},AbortSignal.timeout(90000),async (...args)=>{
          if (projectSteer) {
            let turns=0;
            return {async turn() { turns++; await hold; return JSON.stringify({result:turns===1?'Fixture passed':'Follow-up verified in same workspace',patch:'',check:'skipped'}); }, async close() {}};
          }
          const open=provider ? require('../check-worker/clients.cjs').scriptedSession : openSession;
          const session=await open(...args);
          return {...session,async turn(prompt){
            const result=await session.turn(prompt);
            await hold;
            return result;
          }};
        }));
        for(let i=0;i<100 && (await store.list()).filter(j=>j.status==='running').length!==workers.length;i++) await sleep(20);
        assert.equal((await store.list()).filter(j=>j.status==='running').length,workers.length);
      }
    }
    const jobs=(await store.list()).sort((a,b)=>a.taskNumber-b.taskNumber);
    assert.equal(jobs.length,2);
    assert.ok(jobs.every(job=>job.status==='running'));
    assert.match(jobs[0].goal,/login/i);
    assert.match(jobs[1].goal,/scheme/i);
    assert.equal(jobs[1].project,(provider || projectSteer)?'atlas':null);
    const target=projectSteer?1:0, untouched=projectSteer?0:1;
    assert.deepEqual(await store.instructions(jobs[untouched].id,'0'),[]);
    const instructions=await store.instructions(jobs[target].id,'0');
    assert.equal(instructions.length,1);
    assert.match(instructions[0].message,/second case/i);
    const beforeFinish=replies.length;
    for(let i=0;i<60 && starts.length<2;i++) await sleep(50);
    assert.deepEqual(starts.sort(),[1,2]);
    assert.deepEqual(proactive,[]);
    release();
    await Promise.all(workers);
    const other=(await store.history(jobs[untouched].id)).at(-1);
    assert.equal(other.detail,provider?'first reply':'Fixture passed');
    const last=(await store.history(jobs[target].id)).at(-1);
    assert.equal(last.detail,provider?'correction received':'Follow-up verified in same workspace');
    if (provider) {
      assert.equal(last.evidence.provider,provider);
      assert.equal(last.evidence.changes,'retained');
      assert.deepEqual(last.evidence.checks,['Repository check passed']);
      const output=join(root,'results',jobs[0].id);
      const files=await readdir(output);
      assert.equal(files.length,1);
      const artifact=JSON.parse(readFileSync(join(output,files[0]),'utf8'));
      assert.match(artifact.patch,/^\+corrected$/m);
      assert.equal(artifact.check,'passed');
      execFileSync('git',['apply','--check','-'],{cwd:root,input:artifact.patch});
      const second=join(root,'results',jobs[1].id);
      const secondFiles=await readdir(second);
      assert.equal(secondFiles.length,1);
      const untouched=JSON.parse(readFileSync(join(second,secondFiles[0]),'utf8'));
      assert.equal(untouched.project,'atlas');
      assert.notEqual(untouched.base,artifact.base);
      const atlas=join(root,'atlas');
      assert.equal(untouched.base,execFileSync('git',['rev-parse','HEAD'],{cwd:atlas,encoding:'utf8'}).trim());
      assert.match(untouched.patch,/^\+original$/m);
      assert.doesNotMatch(untouched.patch,/corrected/);
      assert.equal(untouched.check,'passed');
      execFileSync('git',['apply','--check','-'],{cwd:atlas,input:untouched.patch});
    }
    for(let i=0;i<100 && replies.length<beforeFinish+2;i++) await sleep(50);
    assert.deepEqual(proactive,replies.slice(beforeFinish));
    assert.deepEqual(replies.slice(beforeFinish).sort(),[1,2].map(n=>'Task '+n+(provider ? ' finished. Changes saved. The repository check passed.' : projectSteer ? ' finished. No changes saved. No passing check was recorded.' : ' is finished.')));
    console.log('PASS:',provider||'fixture','two concurrent tasks, only task '+jobs[target].taskNumber+' corrected, both finish messages received.');
    if (!provider) {
      let lost=false;
      phone.on(rtc.RoomEvent.ParticipantDisconnected,peer=>{if(peer.identity==='voice-agent') lost=true;});
      await server.close();
      for(let i=0;i<100 && !lost;i++) await sleep(50);
      assert.ok(lost,'Phone did not observe the departing voice agent');
      assert.ok(phone.isConnected,'The phone should still have a LiveKit connection');
      await phone.disconnect();
      server=new VoiceRoom(store,()=>{});
      const replacement=new rtc.Room();
      const afterRestart=[];
      let ready=false;
      replacement.on(rtc.RoomEvent.DataReceived,(bytes,peer)=>{
        if(peer?.identity!=='voice-agent') return;
        const packet=JSON.parse(Buffer.from(bytes).toString());
        if(packet.type==='ready') ready=true;
        else afterRestart.push(packet.text);
      });
      try {
        const fresh=await server.issue(manual,Date.now()+5000);
        await replacement.connect(ws,fresh.token,{autoSubscribe:false});
        assert.ok(replacement.remoteParticipants.has('voice-agent'));
        assert.equal(fresh.readyProbe,true);
        for(let i=0;i<20 && !ready;i++){
          await replacement.localParticipant.publishData(Buffer.from('ready?'),{reliable:true});
          await sleep(400);
        }
        assert.ok(ready,'Replacement voice service did not acknowledge readiness');
        await replacement.localParticipant.publishData(Buffer.from('snooze'),{reliable:true});
        for(let i=0;i<100 && !afterRestart.length;i++) await sleep(50);
        assert.deepEqual(afterRestart,['Routine updates paused for fifteen minutes.']);
        await replacement.localParticipant.publishData(Buffer.from('digest'),{reliable:true});
        for(let i=0;i<60 && afterRestart.length<2;i++) await sleep(50);
        assert.equal(afterRestart[1],'No pending updates.');
        await sleep(Math.max(0,fresh.expiresAt-Date.now()+100));
        assert.ok(replacement.isConnected);
        await replacement.localParticipant.publishData(Buffer.from('snooze'),{reliable:true});
        await sleep(750);
        assert.equal(afterRestart.length,2,'An expired connected client received a reply');
        assert.equal(server.sessions.size,0,'The expired control packet was not rejected');
        console.log('PASS: expired control rejected while the WebRTC transport stayed connected.');
        console.log('PASS: detected agent departure and exchanged controls with a replacement room.');
      } finally {await replacement.disconnect();}
    }
  } finally {
    release();
    await Promise.allSettled(workers);
    await phone.disconnect();
    await source?.close();
    await server?.close();
    await io?.close();
    await app?.close();
    if(provider) await db.end(); else await db.close();
    if(root) await rm(root,{recursive:true,force:true,maxRetries:4});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(async()=>{
  for(const child of children) if(child.exitCode===null) child.kill();
  await rtc.dispose();
});

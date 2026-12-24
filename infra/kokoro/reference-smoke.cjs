'use strict';
// Opt-in Windows + WSL test: synthetic audio only; no phone, microphone, or LiveKit.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),net=require('node:net');
const {spawn}=require('node:child_process');
const {startReference,makeProcessTurn,linuxPath}=require('../usb-voice-check/bridge.cjs');
const {createHostedHttp}=require('../../apps/control/dist/hosted-http');
const {createSpeechService,validSpeechWav}=require('../../apps/control/dist/speech');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function ready(url,child){for(let i=0;i<240;i++){if(child&&child.exitCode!==null)throw Error('Local engine exited');try{const response=await fetch(url,{signal:AbortSignal.timeout(500)});await response.body?.cancel();if(response.ok)return;}catch{}await pause(250);}throw Error('Local service unavailable');}
(async()=>{
 if(process.platform!=='win32')throw Error('This bridge fixture requires Windows and WSL');
 const python=process.env.FLEET_KOKORO_LINUX_PYTHON,models=process.env.FLEET_KOKORO_MODEL_DIR,linuxNode=process.env.FLEET_USB_LINUX_NODE,pcmPath=process.env.FLEET_SYNTHETIC_PCM;
 if(!python?.startsWith('/')||!models?.startsWith('/')||!linuxNode?.startsWith('/')||!pcmPath||!path.isAbsolute(pcmPath))throw Error('Set Linux Python, model, Node and synthetic PCM paths');
 await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(8880,'127.0.0.1',()=>probe.close(resolve));});
 const engine=spawn('wsl.exe',['--exec','timeout','120s','env','FLEET_KOKORO_MODEL_DIR='+models,'FLEET_KOKORO_THREADS=4',python,'-I',linuxPath(path.join(__dirname,'server.py'))],{stdio:'ignore',windowsHide:true});let worker,server;
 try{
  await ready('http://127.0.0.1:8080/');await ready('http://127.0.0.1:8880/health',engine);
  const reference=await startReference(linuxNode);worker=reference.worker;const processTurn=makeProcessTurn(reference.broker);
  const pcm=fs.readFileSync(pcmPath);if(!pcm.length||pcm.length%2||pcm.length>480000)throw Error('Invalid synthetic PCM');const samples=new Int16Array(pcm.length/2);for(let i=0;i<samples.length;i++)samples[i]=pcm.readInt16LE(i*2);
  const start=performance.now(),reply=await processTurn(samples),afterReference=performance.now();assert.match(reply,/^Session notes on paired is running\. Response: \d+ notes saved locally\.$/);
  const apps=createHostedHttp({},async token=>{if(token!=='fixture')throw Error('denied');return {issuer:'fixture',subject:'owner'};},'https://owner.example.invalid',undefined,undefined,undefined,undefined,undefined,undefined,undefined,createSpeechService(true));
  server=http.createServer(apps.owner);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const base='http://127.0.0.1:'+server.address().port;
  const post=(token,origin='https://owner.example.invalid')=>fetch(base+'/api/voice/speech',{method:'POST',headers:{'cf-access-jwt-assertion':token,origin,'content-type':'application/json'},body:JSON.stringify({text:reply})});
  assert.equal((await post('invalid')).status,401);assert.equal((await post('fixture','https://other.invalid')).status,403);const response=await post('fixture');assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/^audio\/wav/);const wav=Buffer.from(await response.arrayBuffer());assert(validSpeechWav(wav));
  console.log('PASS: synthetic Whisper → reference SDK → authenticated speech → real Kokoro WAV; transcript/reference '+Math.round(afterReference-start)+'ms, speech '+Math.round(performance.now()-afterReference)+'ms');
 }finally{if(server)await new Promise(resolve=>server.close(resolve));if(worker){if(!worker.stdin.destroyed){worker.stdin.write(JSON.stringify({type:'stop'})+'\n');worker.stdin.end();}setTimeout(()=>worker.kill(),3000).unref();}engine.kill();}
})().catch(()=>{console.error('Synthetic speech integration failed.');process.exitCode=1});

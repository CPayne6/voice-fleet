'use strict';
// Optional Windows + WSL synthetic benchmark. No phone, microphone, or LiveKit.
const assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net'),path=require('node:path');
const {spawn}=require('node:child_process');const {linuxPath}=require('../usb-voice-check/bridge.cjs');
const {createHostedHttp}=require('../../apps/control/dist/hosted-http');const {createSpeechService,validSpeechWav}=require('../../apps/control/dist/speech');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function ready(child){for(let i=0;i<240;i++){if(child.exitCode!==null)throw Error('Local engine exited');try{const r=await fetch('http://127.0.0.1:8880/health',{signal:AbortSignal.timeout(500)});await r.body?.cancel();if(r.ok)return;}catch{}await pause(250);}throw Error('Local engine unavailable');}
(async()=>{
 if(process.platform!=='win32')throw Error('This benchmark requires Windows and WSL');
 const python=process.env.FLEET_KOKORO_LINUX_PYTHON,models=process.env.FLEET_KOKORO_MODEL_DIR,threads=process.env.FLEET_KOKORO_THREADS||'4';if(!python?.startsWith('/')||!models?.startsWith('/')||!/^[1-8]$/.test(threads))throw Error('Set Linux Python, model directory and thread count');
 await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(8880,'127.0.0.1',()=>probe.close(resolve));});
 const engine=spawn('wsl.exe',['--exec','timeout','120s','env','FLEET_KOKORO_MODEL_DIR='+models,'FLEET_KOKORO_THREADS='+threads,python,'-I',linuxPath(path.join(__dirname,'server.py'))],{stdio:'ignore',windowsHide:true});let server;
 try{await ready(engine);const apps=createHostedHttp({},async token=>{if(token!=='fixture')throw Error('denied');return {issuer:'fixture',subject:'owner'};},'https://owner.example.invalid',undefined,undefined,undefined,undefined,undefined,undefined,undefined,createSpeechService(true));server=http.createServer(apps.owner);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const url='http://127.0.0.1:'+server.address().port+'/api/voice/speech';
 for(let i=1;i<=5;i++){const start=performance.now();const response=await fetch(url,{method:'POST',headers:{'cf-access-jwt-assertion':'fixture',origin:'https://owner.example.invalid','content-type':'application/json'},body:JSON.stringify({text:'Session notes on paired is running. Response: zero notes saved locally.'})});assert.equal(response.status,200);const reader=response.body.getReader(),first=await reader.read(),firstAt=performance.now();assert(!first.done);const chunks=[first.value];for(;;){const part=await reader.read();if(part.done)break;chunks.push(part.value);}const wav=Buffer.concat(chunks);assert(validSpeechWav(wav));console.log('turn '+i+' first_wav_byte_ms '+Math.round(firstAt-start)+' complete_ms '+Math.round(performance.now()-start)+' bytes '+wav.length);}
 }finally{if(server)await new Promise(resolve=>server.close(resolve));engine.kill();}
})().catch(()=>{console.error('Synthetic speech benchmark unavailable.');process.exitCode=1});

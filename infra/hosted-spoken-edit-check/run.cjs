'use strict';
// Synthetic SAPI PCM over stdin -> local Whisper -> Linux hosted fixture. No microphone or audio file.
const {spawn}=require('node:child_process');const {posix,join}=require('node:path');const {readFileSync}=require('node:fs');const {createHash}=require('node:crypto');const net=require('node:net');
const {transcribe}=require('../../apps/voice/dist/audio');
const {WakeGate,parseCommand}=require('../../packages/fleet/dist/commands');
const {ManualCommand}=require('../../apps/voice/dist/manual-command');
let phase='configuration';
function exactCommand(transcript){
 if(typeof transcript!=='string'||transcript.length>2200)throw Error('Invalid synthetic transcript');
 const resolved=new ManualCommand().resolve(transcript,new WakeGate(),'Fleet');
 if(!('command'in resolved))throw Error('Synthetic speech was not recognized as an authorized command');
 const parsed=parseCommand(resolved.command),normal=value=>value.toLowerCase().replace(/[.!?]+$/,'').trim().replace(/\s+/g,' ');
 if(parsed.kind!=='connector-session-steer'||parsed.connector!=='paired'||parsed.name!=='atlas'||normal(parsed.message)!=='make the first change')throw Error('Synthetic speech did not resolve to the exact intended target and instruction');
 return resolved.command;
}
async function free(port){await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(port,'127.0.0.1',()=>server.close(resolve));});}
async function ready(url,child){for(let n=0;n<240;n++){if(child.exitCode!==null||child.fixtureFailed)throw Error('Local service exited');try{const response=await fetch(url,{signal:AbortSignal.timeout(500),redirect:'error'});await response.body?.cancel();if(response.ok)return;}catch{}await new Promise(r=>setTimeout(r,250));}throw Error('Local service unavailable');}
async function startServices(root,lifetimeSeconds=180){
 if(!Number.isInteger(lifetimeSeconds)||lifetimeSeconds<1||lifetimeSeconds>1200)throw Error('Invalid service lifetime');
 const lifetime=String(lifetimeSeconds);
 phase='runtime paths';const binary=process.env.FLEET_SPOKEN_WHISPER_BIN,model=process.env.FLEET_SPOKEN_WHISPER_MODEL,needKokoro=process.env.FLEET_SPOKEN_KOKORO==='1',python=process.env.FLEET_SPOKEN_KOKORO_PYTHON,models=process.env.FLEET_SPOKEN_KOKORO_MODELS;
 if(!binary||!model||(needKokoro&&(!python?.startsWith('/')||!models?.startsWith('/'))))throw Error('Local runtime paths required');
 phase='asset verification';for(const [file,expected] of [[binary,'214418f6705775f8a10fa21f9e4c76f1cd64b3446253cb4d6d9ce0d7c54e9292'],[model,'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002']])if(createHash('sha256').update(readFileSync(file)).digest('hex')!==expected)throw Error('Local Whisper asset mismatch');
 phase='loopback port check';await free(8080);if(needKokoro)await free(8880);
 phase='service startup';const whisper=spawn(process.execPath,[join(__dirname,'whisper-guard.cjs'),binary,model,lifetime],{stdio:['pipe','ignore','ignore'],windowsHide:true});
 const engine=needKokoro?spawn('wsl.exe',['--exec','/usr/bin/timeout',lifetime+'s','/usr/bin/env','FLEET_KOKORO_MODEL_DIR='+models,'FLEET_KOKORO_THREADS=4',python,'-I',root+'/infra/hosted-spoken-edit-check/kokoro-guard.py',root+'/infra/kokoro/server.py',lifetime],{stdio:['pipe','ignore','ignore'],windowsHide:true}):null;
 const done=child=>new Promise(resolve=>{child.once('error',()=>{child.fixtureFailed=true;});child.once('close',resolve);});
 const whisperDone=done(whisper),engineDone=engine?done(engine):Promise.resolve();
 let stopped=false;const stop=async()=>{if(stopped)return;stopped=true;clearTimeout(watchdog);if(engine&&!engine.stdin.destroyed)engine.stdin.end();if(!whisper.stdin.destroyed)whisper.stdin.end();await Promise.all([engineDone,whisperDone]);};
 const watchdog=setTimeout(()=>{void stop();},lifetimeSeconds*1000);watchdog.unref();
 stop.running=()=>!stopped&&[whisper,engine].every(proc=>!proc||(proc.exitCode===null&&proc.signalCode===null&&!proc.fixtureFailed));
 try{phase='whisper readiness';await ready('http://127.0.0.1:8080/',whisper);if(engine){phase='speech engine readiness';await ready('http://127.0.0.1:8880/health',engine);}return stop;}catch(error){await stop();throw error;}
}
async function main(){
 const root=process.env.FLEET_SPOKEN_LINUX_ROOT,node=process.env.FLEET_SPOKEN_LINUX_NODE;
 if(!root?.startsWith('/')||!node?.startsWith('/')||/[\x00-\x1f]/.test(root+node))throw Error('Linux fixture paths required');
 const stop=process.env.FLEET_SPOKEN_START_SERVICES==='1'?await startServices(root):async()=>{};
 try {
 phase='synthetic PCM input';const chunks=[];let length=0;for await(const chunk of process.stdin){length+=chunk.length;if(length>480000)throw Error('Synthetic input too large');chunks.push(chunk);}if(!length||length%2)throw Error('Invalid synthetic PCM');
 const bytes=Buffer.concat(chunks),samples=new Int16Array(length/2+9600);for(let i=0;i<length/2;i++)samples[i+4800]=bytes.readInt16LE(i*2);
 phase='local transcription';const transcript=await transcribe(samples);phase='exact route validation';exactCommand(transcript);
 const env=['PATH='+posix.dirname(node)+':/usr/bin:/bin','ACCEPT_SPOKEN=1','ACCEPT_KOKORO='+(process.env.FLEET_SPOKEN_KOKORO==='1'?'1':'0')];
 phase='hosted fixture';const child=spawn('wsl.exe',['--exec','/usr/bin/env',...env,node,root+'/infra/hosted-handsfree-check/run.cjs'],{stdio:['pipe','pipe','ignore'],windowsHide:true});
 let output='';child.stdout.on('data',chunk=>{output=(output+chunk.toString()).slice(-8000);});
 const done=new Promise((resolveDone,reject)=>{child.once('error',reject);child.once('exit',(code)=>code===0?resolveDone():reject(Error('Hosted integration failed')));});
 child.stdin.end(JSON.stringify({transcript})+'\n');const timeout=setTimeout(()=>child.kill(),210000);timeout.unref();
 try{await done;}finally{clearTimeout(timeout);}
 for(const line of output.split(/\r?\n/))if(line.startsWith('PASS:'))console.log(line);
 console.log('PASS: generated speech resolved to the exact paired edit without remapping.');
 } finally {await stop();}
}
if(require.main===module)main().catch(()=>{console.error('Synthetic hosted speech integration failed at '+phase+'.');process.exitCode=1;});
module.exports={exactCommand,startServices};

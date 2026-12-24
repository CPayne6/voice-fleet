'use strict';
// One-turn USB test fixture. This is not a production authentication or voice service.
const {createServer}=require('node:http');
const {spawn}=require('node:child_process');
const {timingSafeEqual}=require('node:crypto');
const readline=require('node:readline');
const {resolve}=require('node:path');
const {PairedBroker,pairedNamespace}=require('../../apps/control/dist/paired-broker');
const {VoiceRoom}=require('../../apps/control/dist/voice-room');
const {handleTranscript}=require('../../apps/voice/dist/commands');
const {transcribe}=require('../../apps/voice/dist/audio');
const {ManualCommand}=require('../../apps/voice/dist/manual-command');
const {WakeGate,parseCommand}=require('../../packages/fleet/dist/commands');
const {createSpeechService}=require('../../apps/control/dist/speech');
const binding={id:'00000000-0000-4000-8000-000000000001',proof:'fixture-proof',sessionId:'notes-session',generation:'fixture-generation',grant:'followup'};
const store={list:async()=>[{...binding,status:'claimed',displayName:'notes'}],authorize:async(id,proof,sessionId,generation)=>id===binding.id&&proof===binding.proof&&sessionId===binding.sessionId&&generation===binding.generation?binding:null};
function linuxPath(file){const match=/^([A-Za-z]):[\\/](.*)$/.exec(file);if(!match)throw Error('Windows workspace path required');return '/mnt/'+match[1].toLowerCase()+'/'+match[2].replaceAll('\\','/');}
function createHandler(secret,processTurn,finished,maxTurns=1,report=()=>{},readyCheck=async()=>true,speech=createSpeechService(false)){
 if(!Number.isInteger(maxTurns)||maxTurns<1||maxTurns>3)throw Error('Invalid turn limit');
 const secretBytes=Buffer.from(secret);let used=0,busy=false,finalGrace=false,speechActive=0,finalTimer;
 const scheduleFinal=()=>{if(!finished||!finalGrace||speechActive)return;clearTimeout(finalTimer);finalTimer=setTimeout(finished,30000);finalTimer.unref();};
 return async(req,res)=>{
  const deny=(status)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end('{}');};
  const authorization=req.headers.authorization||'', supplied=Buffer.from(authorization.startsWith('Bearer ')?authorization.slice(7):'');
  if(supplied.length!==secretBytes.length||!timingSafeEqual(supplied,secretBytes))return deny(401);
  if(req.method==='GET'&&req.url==='/ready'){
   let ready=false;try{ready=(used<maxTurns||finalGrace)&&!busy&&await readyCheck();}catch{}
   report(ready?'ready':'not ready');res.writeHead(ready?200:503,{'content-type':'application/json','cache-control':'no-store'});return res.end(JSON.stringify({ready}));
  }
  if(req.method==='POST'&&req.url==='/speech'){
   if((req.headers['content-type']||'').split(';')[0].trim()!=='application/json')return deny(400);
   speechActive++;clearTimeout(finalTimer);const abort=new AbortController();const closed=()=>{if(!res.writableEnded)abort.abort();};res.once('close',closed);
   try{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>4096)throw Error('Invalid input');chunks.push(chunk);}
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));const wav=await speech('usb',body,abort.signal);
    if(abort.signal.aborted||res.destroyed)return;res.writeHead(200,{'content-type':'audio/wav','content-length':String(wav.length),'cache-control':'no-store','x-content-type-options':'nosniff'});res.end(wav);
   }catch(error){if(!res.destroyed&&!abort.signal.aborted)deny(error?.status===429?429:error?.status===400?400:503);}finally{res.off('close',closed);speechActive--;scheduleFinal();}return;
  }
  if(req.method!=='POST'||req.url!=='/turn'||req.headers['content-type']!=='application/octet-stream')return deny(400);
  if(used>=maxTurns||busy)return deny(409);used++;busy=true;report('received');if(finished&&used>=maxTurns)res.once('finish',()=>{finalGrace=true;scheduleFinal();});
  const chunks=[];let size=0;
  try{for await(const chunk of req){size+=chunk.length;if(size>480000)throw Error('Turn too long');chunks.push(chunk);}if(!size||size%2)throw Error('Invalid PCM');
   const pcm=Buffer.concat(chunks);const samples=new Int16Array(size/2);for(let i=0;i<samples.length;i++)samples[i]=pcm.readInt16LE(i*2);
   const text=await processTurn(samples);if(typeof text!=='string'||text.length>2200)throw Error('Invalid result');
   report((text==='Saved the test note.'||text==='That test note was already saved.')?'reference note success':/^Session notes on paired is running\. Response: [0-9]{1,4} notes saved locally\.$/.test(text)?'status success':'failed');
   res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({text}));
  }catch{report('failed');deny(400);}finally{busy=false;}
 };
}
async function startReference(linuxNode) {
 const env={...process.env};for(const key of Object.keys(env))if(/^(?:FLEET_|CF_ACCESS_|LIVEKIT_|PG)/.test(key))delete env[key];
 const root=resolve(__dirname,'../..'),linuxRoot=linuxPath(root),broker=new PairedBroker(store),worker=spawn('wsl.exe',['--exec',linuxNode,linuxPath(__dirname+'\\reference-worker.cjs'),linuxRoot],{env,stdio:['pipe','pipe','ignore'],windowsHide:true});
 const output=readline.createInterface({input:worker.stdout});let readyResolve,readyReject;const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
 worker.stdin.on('error',()=>{});worker.once('error',readyReject);worker.once('exit',()=>readyReject(Error('Reference agent exited')));
 output.on('line',async line=>{let item;try{item=JSON.parse(line);}catch{return;}if(item.type==='ready'){readyResolve();return;}if(item.type!=='request')return;
  try{const match=/^\/api\/paired\/([a-f0-9-]{36})\/(poll|result)$/.exec(item.route);if(!match)throw Error('Unexpected route');const body=item.body;let value;
   if(match[2]==='poll')value={request:await broker.poll(match[1],item.proof,body.sessionId,body.generation)};
   else{await broker.result(match[1],item.proof,body.sessionId,body.generation,body.requestId,body.result);value={};}
   worker.stdin.write(JSON.stringify({type:'reply',id:item.id,ok:true,value})+'\n');
  }catch{worker.stdin.write(JSON.stringify({type:'reply',id:item.id,ok:false})+'\n');}
 });
 let timer;try {await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Reference agent did not start')),15000);timer.unref();})]);} catch(error) {worker.stdin.end();worker.kill();throw error;} finally {clearTimeout(timer);}
 return {broker,worker};
}
// Explicit button tap is the authorization boundary for this local test only.
function fixtureCommand(transcript) {
 if(typeof transcript!=='string'||transcript.length>2200)return null;
 let text=transcript.trim();
 for(let n=0;n<3;n++){const next=text.replace(/^fleet(?:[\s,.:;!?]+|$)/i,'');if(next===text)break;text=next.trim();}
 const result=new ManualCommand().resolve(text,new WakeGate(),'Fleet');
 if('command'in result){const parsed=parseCommand(result.command);if((parsed.kind==='status'&&parsed.task===undefined)||(parsed.kind==='connector-session-status'&&parsed.name==='notes'&&parsed.connector==='paired'))return {kind:'status',command:'check session notes on paired'};}
 let note=text.toLowerCase().replace(/[.!?,;:]+$/,'').trim().replace(/\s+/g,' ');
 for(let n=0;n<2;n++){const next=note.replace(/^(?:please|could you|can you|would you)\s+/,'');if(next===note)break;note=next;}
 note=note.replace(/[,;:]?\s+please$/,'').trim();
 if(note==='check session notes on paired')return {kind:'status',command:'check session notes on paired'};
 if(note==='take a note'||note==='save a note')return {kind:'note',command:'tell session notes on paired to remember the login form'};
 return null;
}
function makeProcessTurn(broker,infer=transcribe,report=()=>{}) {
 const voice=new VoiceRoom({list:async()=>[]},()=>{},false,undefined,new Map(),undefined,async name=>name==='paired'?pairedNamespace(store,broker):undefined);
 const connectors=voice.connectorVoiceControls();
 const controls={...connectors,status:async()=>connectors.connectorSessionStatus('paired','notes'),queue:async()=>{throw Error('Unavailable');}};
 return async samples=>{
  const padded=new Int16Array(samples.length+9600);padded.set(samples,4800);
  let text;try{text=await infer(padded);}catch(error){report('transcription failed');throw error;}
  const command=fixtureCommand(text);if(!command){report('command rejected');return 'Say check status or take a note.';}
  report(command.kind==='status'?'status command':'note command');
  const response=await handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text:command.command})),controls);
  if(command.kind==='note'){
   if(response==='Response from notes on paired: Saved your note locally.')return 'Saved the test note.';
   if(response==='Response from notes on paired: That note was already saved.')return 'That test note was already saved.';
   return "I couldn't confirm the test note was saved.";
  }
  return response||'No response.';
 };
}
async function main(){
 const secret=process.env.FLEET_USB_TEST_SECRET;if(!/^[A-Za-z0-9_-]{43}$/.test(secret||''))throw Error('Set a fresh 32-byte base64url FLEET_USB_TEST_SECRET');
 const port=Number(process.env.FLEET_USB_TEST_PORT||'3219');if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid port');
 const rawLimit=process.env.FLEET_USB_MAX_TURNS||'1';if(!/^[1-3]$/.test(rawLimit))throw Error('Invalid turn limit');const maxTurns=Number(rawLimit);
 const linuxNode=process.env.FLEET_USB_LINUX_NODE;if(!linuxNode||!linuxNode.startsWith('/'))throw Error('Set FLEET_USB_LINUX_NODE to an existing Linux Node 22 executable');
 const {broker,worker}=await startReference(linuxNode);
 const report=marker=>console.log(marker);
 const processTurn=makeProcessTurn(broker,transcribe,report);
 const readyCheck=async()=>{
  if(worker.exitCode!==null||worker.killed)return false;
  const response=await fetch('http://127.0.0.1:8080/',{signal:AbortSignal.timeout(1500),redirect:'error'});
  await response.body?.cancel();return response.ok;
 };
 const speech=createSpeechService(process.env.FLEET_LOCAL_SPEECH==='1');
 const server=createServer(createHandler(secret,processTurn,()=>cleanup(),maxTurns,report,readyCheck,speech));server.requestTimeout=35000;server.headersTimeout=5000;
 let closed=false;const cleanup=()=>{if(closed)return;closed=true;if(server.listening)server.close();if(!worker.stdin.destroyed){worker.stdin.write(JSON.stringify({type:'stop'})+'\n');worker.stdin.end();}setTimeout(()=>worker.kill(),3000).unref();};
 process.once('SIGINT',cleanup);process.once('SIGTERM',cleanup);server.once('close',cleanup);
 try {await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});} catch(error) {cleanup();throw error;}
 setTimeout(cleanup,15*60*1000).unref();
 console.log('USB voice fixture ready on loopback port '+port+'.');
}
if(require.main===module)main().catch(()=>{console.error('USB voice fixture unavailable.');process.exitCode=1;});
module.exports={createHandler,linuxPath,startReference,makeProcessTurn,fixtureCommand};

'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {startServices}=require('../hosted-spoken-edit-check/run.cjs');
const {createSpeechService}=require('../../apps/control/dist/speech');
const {transcribe}=require('../../apps/voice/dist/audio');
const {managerVoice}=require('../../apps/control/dist/manager-voice');

async function startVoice(){
  if(process.platform!=='win32')throw Error('Use the Windows launcher');
  const preset=path.join(os.homedir(),'.fleet-local-voice.json');
  const paths=fs.existsSync(preset)?JSON.parse(fs.readFileSync(preset,'utf8')):{};
  for(const key of ['WHISPER_BIN','WHISPER_MODEL','KOKORO_PYTHON','KOKORO_MODELS']){
    const name='FLEET_SPOKEN_'+key;
    const value=process.env[name]||paths[key];
    if(typeof value!=='string'||/[\x00-\x1f]/.test(value)||
      (key.startsWith('WHISPER')?!/^[a-z]:[\\/]/i.test(value):!value.startsWith('/')))throw Error('Missing runtime path');
    process.env[name]=value;
  }
  const root=execFileSync('wsl.exe',['--exec','wslpath','-u',path.resolve(__dirname,'../..')],{encoding:'utf8',windowsHide:true}).trim();
  if(!root.startsWith('/')||/[\x00-\x1f]/.test(root))throw Error('Linux checkout required');
  process.env.FLEET_SPOKEN_KOKORO='1';
  return startServices(root,1200);
}

// Raw PCM deliberately never enters the JSON routes. Mounted only behind the local
// HTTPS host and cookie checks, with the same owner and exact manager grant.
function voiceRoutes(stop,brokers,owner,origin,authenticated){
  const speech=createSpeechService(true);
  const voice=managerVoice(brokers,owner);
  let recording=false;
  return async(q,r)=>{
    const deny=code=>{if(!r.destroyed){r.writeHead(code);r.end()}};
    const version=q.headers['x-fleet-manager'];
    const current=async()=>stop.running()&&authenticated(q)&&!r.destroyed&&
      typeof version==='string'&&(await voice.version())===version;
    const capture=q.url==='/dev/manager/transcribe';
    if(q.method!=='POST'||q.headers.origin!==origin||
       (q.headers['sec-fetch-site']&&q.headers['sec-fetch-site']!=='same-origin')||
       q.headers['content-type']!==(capture?'application/octet-stream':'application/json'))return deny(403);
    const length=Number(q.headers['content-length']);
    if(!Number.isSafeInteger(length)||length<1||length>(capture?640000:4096)||capture&&length%2)return deny(400);
    if(capture&&recording)return deny(429);
    if(capture)recording=true;
    const controller=new AbortController();
    r.once('close',()=>controller.abort());
    try{
      if(!await current())return deny(403);
      const bytes=Buffer.alloc(length);
      let offset=0;
      for await(const chunk of q){
        if(offset+chunk.length>length)return deny(400);
        offset+=chunk.copy(bytes,offset);
      }
      if(offset!==length||!await current())return deny(400);
      if(q.url==='/dev/manager/ready'){
        if(bytes.toString()!=='{}')return deny(400);
        r.writeHead(204);
        return r.end();
      }
      let output;
      if(capture){
        const samples=new Int16Array(length/2+9600);
        for(let i=0;i<length/2;i++)samples[i+4800]=bytes.readInt16LE(i*2);
        const text=(await transcribe(samples,(url,opts)=>fetch(url,{...opts,redirect:'error'}),20000,controller.signal)).trim();
        if(!text||text.length>2000)return deny(422);
        output=JSON.stringify({text});
      }else{
        output=await speech('pc',JSON.parse(bytes.toString()),controller.signal);
      }
      if(!await current())return deny(403);
      r.writeHead(200,{'Content-Type':capture?'application/json':'audio/wav','Cache-Control':'private, no-store'});
      r.end(output);
    }catch{return deny(503)}
    finally{if(capture)recording=false}
  };
}
module.exports={startVoice,voiceRoutes};

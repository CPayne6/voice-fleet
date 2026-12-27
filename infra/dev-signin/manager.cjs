'use strict';
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createRequire}=require('node:module');

// Dev server only. Mount after the hosted API's owner verification, JSON and origin checks.
async function mount(app,brokers,authenticated,req,{voice=false,demo=false}={}) {
  const root=path.resolve(__dirname,'../../apps/client');
  const client=createRequire(path.join(root,'package.json'));
  const {build}=await import(pathToFileURL(client.resolve('vite')).href);
  const built=await build({root,configFile:false,envFile:false,publicDir:false,logLevel:'error',
    define:{'process.env.NODE_ENV':'"production"'},
    build:{write:false,lib:{entry:path.join(root,'src/DevManager.tsx'),formats:['es'],fileName:'manager'}}});
  const output=(Array.isArray(built)?built[0]:built).output;
  const code=output.find(asset=>asset.isEntry)?.code;
  const css=output.find(asset=>asset.fileName.endsWith('.css'))?.source;
  if(!code||!css) throw Error('Missing manager assets');
  app.get('/dev/manager',(_q,r)=>r.type('html').send(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><title>Fleet · Local manager</title><link rel="stylesheet" href="/dev/manager.css"><div id="root" data-voice="'+voice+'" data-demo="'+demo+'"></div><script type="module" src="/dev/manager.js"></script></html>'));
  app.get('/dev/manager.js',(_q,r)=>r.type('js').send(code));
  app.get('/dev/manager.css',(_q,r)=>r.type('css').send(css));

  if(voice)app.get('/dev/manager/capture.js',(_q,r)=>r.sendFile(path.join(__dirname,'capture.js')));
  const {managerVoice}=req('./manager-voice');
  const {ManualCommand}=req('@fleet/voice/dist/manual-command');
  const {handleTranscript}=req('@fleet/voice/dist/commands');
  const {WakeGate}=req('@fleet/core');
  const spent=new Set();
  let pending=false;
  app.post('/dev/manager/turn',async(q,r)=>{
    const {text,version,requestId}=q.body??{};
    if(Object.keys(q.body??{}).sort().join(',')!=='requestId,text,version' ||
      typeof text!=='string'||!text.trim()||text.length>2000||typeof version!=='string'||
      typeof requestId!=='string'||!/^[a-f0-9-]{36}$/.test(requestId)) return r.sendStatus(400);
    const turn=new ManualCommand().resolve(text,new WakeGate(),'Fleet',true);
    if(!turn.manager) return r.status(422).json({error:'Use the wake phrase and a manager instruction.'});
    if(pending||spent.has(requestId)||spent.size>=1000) return r.sendStatus(409);
    pending=true;
    spent.add(requestId);
    const voice=managerVoice(brokers,r.locals.owner);
    let active=true, deferred=false;
    const authorized=()=>active&&!r.destroyed&&authenticated(q);
    const answer=Promise.withResolvers();
    const stop=()=>{ active=false; answer.resolve(null); };
    r.once('close',stop);
    const timer=setTimeout(stop,90000);
    try {
      if(await voice.version()!==version) return r.sendStatus(409);
      const control={
        managerInstruction:(_id,message)=>voice.send(version,message,authorized,async(response,valid)=>{
          if(await valid()&&authorized()) answer.resolve(response);
        },()=>{deferred=true;}),
        queue:async()=>{throw Error('Manager only');},
      };
      const result=await handleTranscript(Buffer.from(JSON.stringify({type:'transcript',text:turn.command})),control,undefined,'local-pc',true);
      const reply=deferred?await answer.promise:result;
      if(!reply||await voice.version()!==version||!authorized()) return r.sendStatus(409);
      return r.json({reply});
    } catch { if(!r.destroyed) r.sendStatus(503); }
    finally { clearTimeout(timer); stop(); pending=false; }
  });
}
module.exports={mount};

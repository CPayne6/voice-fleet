'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {createHash,timingSafeEqual,randomUUID}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {bootstrap,check,outside}=require('./agent-launcher.cjs');
const {load,store,acquire}=require('./state.cjs');
const {post,runOnce,markInterrupted}=require('./cli.cjs');
const sha=value=>createHash('sha256').update(value).digest('hex');
const denied=()=>{throw Error('Launch unavailable');};
function tokenEqual(a,b){
  return typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
}

// One private profile, one approved project, one connector token. No shell, caller paths, prompts or aliases as IDs.
async function serve(config,token,port,{fetcher=fetch,execute,interval=2000}={}){
  check(config);
  if(typeof token!=='string'||!/^[a-zA-Z0-9_-]{43}$/.test(token)||token===config.proof||
    !Number.isInteger(port)||port<0||port>65535)denied();
  const root=config.stateDirectory;
  const release=acquire(path.join(root,'launcher.lock'));
  const scope=sha(JSON.stringify([config.provider,config.project,config.workspace,config.origin,sha(config.proof)]));
  const stop=new AbortController(),running=new Map();
  const send=(base,route,body,proof)=>post(base,route,body,proof,fetcher);
  const ticketDir=id=>path.join(root,'request-'+sha(id));
  const state=dir=>path.join(dir,config.project+'-'+config.provider+'.json');
  function start(dir){
    if(running.has(dir)||stop.signal.aborted)return;
    const file=state(dir);
    const child=load(file),binding=child.bindings[0];
    if(child.revoked || !binding || child.origin!==config.origin||binding.provider!==config.provider||
      binding.workspace!==config.workspace||binding.allowEdits!==false||binding.manager)denied();
    markInterrupted(file);
    const guard=()=>{
      if(stop.signal.aborted||fs.realpathSync(binding.workspace)!==binding.workspace)denied();
    };
    const work=(async()=>{
      while(!stop.signal.aborted){
        guard();
        if(load(file).revoked)return;
        try{await runOnce(file,binding.id,send,execute,guard);}
        catch(error){if(error.name!=='TimeoutError'&&!(error instanceof TypeError)&&error.status!==429&&!(error.status>=500))throw error;}
        await sleep(interval,undefined,{signal:stop.signal});
      }
    })().catch(()=>{if(!stop.signal.aborted)console.error('A managed agent stopped. Verify its Fleet access.');})
      .finally(()=>running.delete(dir));
    running.set(dir,work);
  }
  async function provision(payload,idempotencyKey){
    const {name,project}=payload??{};
    if(!payload||Object.keys(payload).sort().join(',')!=='name,project'||project!==config.project||
      typeof name!=='string'||name.length>32||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)||
      typeof idempotencyKey!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(idempotencyKey))denied();
    const dir=ticketDir(idempotencyKey),journal=path.join(dir,'launch.json');
    // Reserve once, even after an interrupted response. Never infer a new enrollment from a missing receipt.
    if(fs.existsSync(dir)){
      if(fs.realpathSync(dir)!==dir)denied();
      const prior=load(journal);
      if(prior.scope!==scope||prior.name!==name||!prior.receipt||load(state(dir)).revoked)denied();
      return prior.receipt;
    }
    fs.mkdirSync(dir,{mode:0o700});
    store(journal,{scope,name},{create:true});
    const file=await bootstrap({...config,stateDirectory:dir},fetcher,name);
    const {sessionId}=load(file).bindings[0];
    const receipt={sessionId,name,project,idempotencyKey,requestId:randomUUID()};
    store(journal,{scope,name,receipt});
    start(dir);
    return receipt;
  }
  let busy=false;
  const server=createServer(async(req,res)=>{
    res.setHeader('cache-control','no-store');
    if(req.url!=='/v1/environments/provision'||req.method!=='POST'||req.headers.origin||
       !tokenEqual(req.headers.authorization,'Bearer '+token)){res.writeHead(403).end();return;}
    if(busy||stop.signal.aborted){res.writeHead(503).end();return;}
    busy=true;
    try {
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))denied();
      let data='';
      for await(const chunk of req){data+=chunk;if(data.length>1024)denied();}
      const result=await provision(JSON.parse(data),req.headers['idempotency-key']);
      res.writeHead(202,{'content-type':'application/json'}).end(JSON.stringify(result));
    } catch {res.writeHead(409).end();}
    finally {busy=false;}
  });
  server.requestTimeout=15000;
  let closing;
  const close=()=>closing??=(async()=>{
    stop.abort();
    if(server.listening)await new Promise(done=>server.close(done));
    await Promise.allSettled([...running.values()]);
    release();
  })();
  try{
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
    for(const entry of fs.readdirSync(root,{withFileTypes:true})){
      if(!entry.isDirectory()||!/^request-[a-f0-9]{64}$/.test(entry.name))continue;
      const dir=path.join(root,entry.name);
      try{
        const saved=load(path.join(dir,'launch.json'));
        if(saved.scope!==scope||!saved.receipt||ticketDir(saved.receipt.idempotencyKey)!==dir||load(state(dir)).revoked)continue;
        const file=await bootstrap({...config,stateDirectory:dir},fetcher,saved.name);
        if(load(file).bindings[0].sessionId!==saved.receipt.sessionId)denied();
        start(dir);
      } catch {console.error('Skipped an unavailable launch record. No replacement was started.');}
    }
    return {port:server.address().port,close};
  }catch(error){await close();throw error;}
}
async function main([profile,secret,port]){
  const config=load(profile);
  check(config);
  const stat=fs.lstatSync(secret);
  if(!stat.isFile()||stat.size>128||(process.platform!=='win32'&&(stat.mode&0o077))||
     !outside(config.workspace,fs.realpathSync(profile))||!outside(config.workspace,fs.realpathSync(secret))||
     !/^[1-9][0-9]{0,4}$/.test(port))denied();
  const instance=await serve(config,fs.readFileSync(secret,'utf8').trim(),Number(port));
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>void instance.close());
}
if(require.main===module)main(process.argv.slice(2)).catch(()=>{console.error('Launcher unavailable. Check private profile, token file and loopback port.');process.exitCode=1;});
module.exports={serve};

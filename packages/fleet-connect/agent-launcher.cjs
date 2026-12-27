'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {origin}=require('./enroll.cjs');
const {store,load,acquire}=require('./state.cjs');
const {markInterrupted,runOnce}=require('./cli.cjs');
const sha=text=>createHash('sha256').update(text).digest('hex');
const uuid=id=>typeof id==='string' && /^[a-f0-9-]{36}$/.test(id);
function refuse(){throw Error('Launch unavailable');}
function check(config) {
  const {origin:base,workspace,project,provider,proof,stateDirectory}=config;
  if(origin(base).origin!==base || !['claude','codex'].includes(provider) ||
    typeof proof!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(proof) ||
    typeof project!=='string'||project.length>24 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(project) ||
    fs.realpathSync(workspace)!==workspace || !fs.statSync(workspace).isDirectory() ||
    fs.realpathSync(stateDirectory)!==stateDirectory || !fs.statSync(stateDirectory).isDirectory() ||
    (process.platform!=='win32' && (fs.statSync(stateDirectory).mode&0o077)) ||
    !outside(workspace,stateDirectory)) refuse();
}
function outside(workspace,file) {
  const relative=path.relative(workspace,file);
  return relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative);
}
// Only a local operator can write this helper profile. It is never read from a project or supplied by a manager.
async function bootstrap(config,fetcher=fetch,name) {
  check(config);
  const {origin:base,workspace,project,provider,proof,stateDirectory}=config;
  const file=path.join(stateDirectory,project+'-'+provider+'.json');
  const scope=sha(JSON.stringify([base,workspace,project,provider,sha(proof),name]));
  if(fs.existsSync(file)){
    const existing=load(file),binding=existing.bindings?.[0];
    if(existing.scope!==scope || existing.revoked || existing.origin!==base || existing.bindings.length!==1 ||
      binding.workspace!==workspace || binding.provider!==provider || binding.allowEdits!==false || binding.manager) refuse();
    return file;
  }
  const call=async (op,key,input)=>{
    const response=await fetcher(new URL('/api/launchers/'+op,base),{method:'POST',redirect:'error',
      headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(input),
      signal:AbortSignal.timeout(12000)});
    if(!response.ok)refuse();
    return response.json();
  };
  const child=randomBytes(32).toString('base64url');
  const {ticket}=await call('issue',proof,{project,provider,workspaceHash:sha(workspace),childHash:sha(child)});
  if(typeof ticket!=='string'||!/^[a-zA-Z0-9_-]{43}$/.test(ticket))refuse();
  const result=await call('redeem',child,{ticket,name});
  if(!uuid(result.id)||!Array.isArray(result.bindings)||result.bindings.length!==1)refuse();
  const {id,sessionId,generation,displayName,grant,shareAnswers}=result.bindings[0];
  if(!uuid(id)||!uuid(sessionId)||!uuid(generation)||grant!=='followup'||typeof shareAnswers!=='boolean'||
    result.bindings[0].provider!==provider || displayName!==(name??project).slice(0,24).replace(/-$/,'')+'-'+sessionId.slice(0,7)) refuse();
  check(config);
  store(file,{id:result.id,scope,origin:base,proof:child,revoked:false,bindings:[
    {id,provider,sessionId,generation,displayName,grant,shareAnswers,workspace,allowEdits:false}
  ]},{create:true});
  return file;
}
async function main(profile){
  const config=load(profile);
  check(config);
  if(!outside(config.workspace,fs.realpathSync(profile)))refuse();
  const release=acquire(path.join(config.stateDirectory,config.project+'-'+config.provider+'.lock'));
  try {
    const file=await bootstrap(config);
    markInterrupted(file);
    const state=load(file),member=state.bindings[0];
    const guard=()=>{
      if(fs.realpathSync(member.workspace)!==member.workspace)refuse();
    };
    while(true){
      guard();
      if(load(file).revoked)refuse();
      try{await runOnce(file,member.id,undefined,undefined,guard);}
      catch(error){if(error.name!=='TimeoutError'&&!(error instanceof TypeError)&&error.status!==429&&!(error.status>=500))throw error;}
      await sleep(2000);
    }
  } finally {release();}
}
// Print only the two verifier hashes needed in the operator catalog, never the reusable secret.
function init(profile,base,provider,project,workspace,stateDirectory){
  const config={origin:base,provider,project,workspace:fs.realpathSync(workspace),
    stateDirectory:fs.realpathSync(stateDirectory),proof:randomBytes(32).toString('base64url')};
  check(config);
  if(!outside(config.workspace,fs.realpathSync(path.dirname(profile))))refuse();
  store(profile,config,{create:true});
  return {project,provider,proofHash:sha(config.proof),workspaceHash:sha(config.workspace)};
}
if(require.main===module)void (async()=>{
  const args=process.argv.slice(2);
  if(args[0]==='init' && args.length===7)console.log(JSON.stringify(init(...args.slice(1))));
  else if(args.length===1)await main(args[0]);
  else refuse();
})().catch(()=>{console.error('Agent launcher stopped. Check project approval and the private profile.');process.exitCode=1;});
module.exports={bootstrap,init,check,outside};

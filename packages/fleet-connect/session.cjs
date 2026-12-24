'use strict';
const {spawn}=require('node:child_process');const {realpathSync,statSync,readFileSync}=require('node:fs');const path=require('node:path');const {randomUUID}=require('node:crypto');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function command(provider,id) {
 if(id&&!uuid.test(id))throw Error('Invalid provider session');
 if(provider==='claude')return ['claude',['-p','--tools','','--permission-mode','plan',...(id?['--resume',id]:[]),'--verbose','--output-format','stream-json']];
 if(provider==='codex')return ['codex',['exec','--sandbox','read-only',...(id?['resume',id]:[]),'--json','-']];
 throw Error('Invalid provider');
}
function parse(provider,stream,prior,allowProposal=false) {
 let id,answer;
 for(const line of stream.split('\n')) {if(!line.trim())continue;const x=JSON.parse(line);const next=provider==='codex'&&x.type==='thread.started'?x.thread_id:provider==='claude'&&x.type==='system'&&x.subtype==='init'?x.session_id:undefined;
 if(next!==undefined){if(typeof next!=='string'||!uuid.test(next)||(id&&id!==next)||(prior&&prior!==next))throw Error('Provider identity changed');id=next;}
 if(provider==='claude'&&x.type==='result'&&x.subtype==='success'&&x.is_error!==true)answer=x.result;
 if(provider==='codex'&&x.type==='item.completed'&&x.item?.type==='agent_message')answer=x.item.text;
 }
 if(!id||typeof answer!=='string'||!answer.trim())throw Error('Provider result unavailable');
 if(allowProposal&&/(?:fleet\.workspace-edits\.v1|"changes"\s*:)/.test(answer)){if(Buffer.byteLength(answer)>524288)throw Error('Invalid edit proposal');let value;try{value=JSON.parse(answer)}catch{throw Error('Invalid edit proposal')}if(!value||value.type!=='fleet.workspace-edits.v1'||Object.keys(value).sort().join(',')!=='changes,type'||!Array.isArray(value.changes)||!value.changes.length||value.changes.length>8||value.changes.some(c=>!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).sort().join(',')!=='after,before,path'||typeof c.path!=='string'||typeof c.before!=='string'||typeof c.after!=='string'))throw Error('Invalid edit proposal');return {id,proposal:value.changes};}
 return {id,answer:answer.trim().replace(/[\x00-\x1f\x7f]+/g,' ').slice(0,500)};
}
// Windows npm command shims are batch files, not executables. Resolve the known
// package's declared executable directly; never interpret or execute a .cmd file.
function resolveProvider(provider,platform=process.platform,searchPath=process.env.PATH||'') {
 if(!['claude','codex'].includes(provider))throw Error('Invalid provider');
 if(platform!=='win32')return {bin:provider,prefix:[]};
 const packageName=provider==='claude'?'@anthropic-ai/claude-code':'@openai/codex';
 const directories=searchPath.split(';').filter(Boolean);
 // Prefer native binaries over stale npm packages anywhere on PATH.
 for(const dir of directories){const native=path.join(dir,provider+'.exe');try{if(statSync(native).isFile())return {bin:realpathSync(native),prefix:[]};}catch{}}
 for(const dir of directories) {
  for(const root of [path.join(dir,'node_modules'),...(path.basename(dir).toLowerCase()==='.bin'?[path.dirname(dir)]:[])]){
   try{
    const pkgDir=realpathSync(path.join(root,...packageName.split('/')));const manifest=JSON.parse(readFileSync(path.join(pkgDir,'package.json'),'utf8'));
    if(manifest.name!==packageName)continue;const entry=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.[provider];
    if(typeof entry!=='string'||path.isAbsolute(entry))continue;const target=realpathSync(path.resolve(pkgDir,entry));const relative=path.relative(pkgDir,target);
    if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||!statSync(target).isFile())continue;
    const ext=path.extname(target).toLowerCase();if(ext==='.exe')return {bin:target,prefix:[]};if(['.js','.cjs','.mjs'].includes(ext))return {bin:process.execPath,prefix:[target]};
   }catch{}
  }
 }
 throw Error('Provider executable unavailable');
}
async function run(provider,id,workspace,prompt,launch=spawn,guard=()=>{},resolver=resolveProvider,allowProposal=false) {
 guard();const dir=realpathSync(workspace);if(!statSync(dir).isDirectory())throw Error('Workspace unavailable');if(typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>8192)throw Error('Invalid prompt');
 const [,args]=command(provider,id);const {bin,prefix}=resolver(provider);const env={};for(const k of ['PATH','HOME','USERPROFILE','SYSTEMROOT','TEMP','TMP','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k];
 return await new Promise((resolve,reject)=>{const child=launch(bin,[...prefix,...args],{cwd:dir,env,stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true});let out='',done=false;const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);clearInterval(watch);if(error)reject(error);else resolve(value)};const timer=setTimeout(()=>{child.kill();finish(Error('Provider timed out'))},120000);const watch=setInterval(()=>{try{guard()}catch{child.kill();finish(Error('Device revoked'))}},500);child.stdout.on('data',data=>{out+=data;if(Buffer.byteLength(out)>1048576){child.kill();finish(Error('Provider output exceeded limit'));}});child.stderr.resume();child.on('error',()=>finish(Error('Provider unavailable')));child.on('close',code=>{if(code!==0)return finish(Error('Provider failed'));try{finish(null,parse(provider,out,id,allowProposal))}catch{finish(Error('Provider result unavailable'))}});child.stdin.on('error',()=>{});child.stdin.end(prompt);});
}

function safeSummary(value){if(typeof value!=='string')return undefined;const text=value.trim().replace(/[\x00-\x1f\x7f]+/g,' ');if(!text||text.length>500||/(?:https?:\/\/|\b[^\s@]+@[^\s@]+\b|(?:[A-Za-z]:)?[\\/][^\s]+|\b(?:password|secret|token|api[ _-]?key|private[ _-]?key|credential)\b|\b[0-9]{10,}\b)/i.test(text))return undefined;return text;}
function providerFor(state,persist,launch,guard,resolver,editCapability) {
 return {
  async snapshot(sessionId,generation) {if(state.revoked||sessionId!==state.sessionId||generation!==state.generation)throw Error('Stale binding');if(state.interrupted)return {sessionId,generation,state:'waiting',canFollowUp:false,summary:'Local session outcome is unknown. Revoke and reconnect before sending another task.'};const busy=Object.values(state.requests||{}).some(request=>request.status==='running');const summary=busy?'Local task running.':state.lastEditStatus||(state.shareAnswers&&state.lastAnswer)||({completed:'Local task completed.',failed:'Local task failed.'}[state.turnState])||'Local session ready.';return {sessionId,generation,state:'running',canFollowUp:state.grant==='followup',summary};},
  async acceptIfGeneration({sessionId,expectedGeneration,message,idempotencyKey}) {
   if(guard)guard();if(state.interrupted||state.revoked||state.grant!=='followup'||sessionId!==state.sessionId||expectedGeneration!==state.generation)throw Error('Stale binding');
   state.requests??={};const old=state.requests[idempotencyKey];
   if(old){if(old.message!==message)throw Error('Conflicting request');return {kind:'replayed',sessionId,generation:expectedGeneration,idempotencyKey,requestId:old.requestId};}
   if(Object.keys(state.requests).length>=1000||Object.values(state.requests).some(x=>x.status==='running'))throw Error('Session busy');
   const requestId=randomUUID();state.lastAnswer=undefined;state.lastEditStatus=undefined;state.turnState='running';state.requests[idempotencyKey]={message,requestId,status:'running'};persist(state);
   setImmediate(async()=>{let eventResult,writeMayHaveOccurred=false;try{const instruction=editCapability?message+'\n\nIf an edit is requested, respond only with JSON {"type":"fleet.workspace-edits.v1","changes":[{"path":"relative/path","before":"exact text","after":"replacement"}]}. Otherwise respond with a short answer. Do not use shell commands or write files.':message;const result=await run(state.provider,state.providerId,state.workspace,instruction,launch,guard,resolver,!!editCapability);state.providerId=result.id;persist(state);if(result.proposal){writeMayHaveOccurred=true;let checked;try{checked=await editCapability.apply({connectionId:state.id,changes:result.proposal});}catch(error){if(error?.message==='Workspace edit unavailable')writeMayHaveOccurred=false;throw error;}if(!checked||checked.status!=='checked'||checked.check!=='passed'||!Number.isInteger(checked.files)||checked.files<1||checked.files>8||!Number.isInteger(checked.javascriptChecked)||checked.javascriptChecked<0||checked.javascriptChecked>checked.files)throw Error('Invalid check result');state.lastEditStatus='Workspace edit checked: '+checked.files+' file(s). Git diff check passed. JavaScript syntax checked: '+checked.javascriptChecked+' file(s).' ;eventResult=checked.javascriptChecked>0?'edit_checked_js':'edit_checked';state.lastAnswer=undefined;}else{state.lastEditStatus=undefined;state.lastAnswer=state.shareAnswers?safeSummary(result.answer):undefined;}state.requests[idempotencyKey].status='completed';state.turnState='completed';state.outbox??=[];state.outbox.push({id:randomUUID(),kind:'completed',occurredAt:new Date().toISOString(),...(eventResult?{result:eventResult}:{})});persist(state);}catch{if(writeMayHaveOccurred){state.requests[idempotencyKey].status='unknown';state.turnState='unknown';state.interrupted=true;state.lastAnswer=undefined;state.lastEditStatus=undefined;try{persist(state)}catch{}return;}state.requests[idempotencyKey].status='failed';state.turnState='failed';state.lastAnswer=undefined;state.lastEditStatus=editCapability?'Workspace edit or provider request failed. Check the local workspace.':undefined;state.outbox??=[];state.outbox.push({id:randomUUID(),kind:'failed',occurredAt:new Date().toISOString(),...(editCapability?{result:'edit_unavailable'}:{})});try{persist(state)}catch{}}});
   return {kind:'accepted',sessionId,generation:expectedGeneration,idempotencyKey,requestId};
  }
 };
}
async function execute(state,request,persist,launch,guard,resolver,editCapability){const sdk=require(require('node:fs').existsSync(require('node:path').join(__dirname,'vendor','agent-sdk.cjs')) ? './vendor/agent-sdk.cjs' : '../agent-sdk/index.cjs');return sdk.execute(state,request,providerFor(state,persist,launch,guard,resolver,editCapability));}
module.exports={command,parse,run,execute,providerFor,safeSummary,resolveProvider};

'use strict';
const {spawn}=require('node:child_process');const {realpathSync,statSync}=require('node:fs');const {randomUUID}=require('node:crypto');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function command(provider,id) {
 if(id&&!uuid.test(id))throw Error('Invalid provider session');
 if(provider==='claude')return ['claude',['-p','--tools','','--permission-mode','plan',...(id?['--resume',id]:[]),'--verbose','--output-format','stream-json']];
 if(provider==='codex')return ['codex',['exec','--sandbox','read-only',...(id?['resume',id]:[]),'--json','-']];
 throw Error('Invalid provider');
}
function parse(provider,stream,prior) {
 let id,answer;
 for(const line of stream.split('\n')) {if(!line.trim())continue;const x=JSON.parse(line);const next=provider==='codex'&&x.type==='thread.started'?x.thread_id:provider==='claude'&&x.type==='system'&&x.subtype==='init'?x.session_id:undefined;
 if(next!==undefined){if(typeof next!=='string'||!uuid.test(next)||(id&&id!==next)||(prior&&prior!==next))throw Error('Provider identity changed');id=next;}
 if(provider==='claude'&&x.type==='result'&&x.subtype==='success'&&x.is_error!==true)answer=x.result;
 if(provider==='codex'&&x.type==='item.completed'&&x.item?.type==='agent_message')answer=x.item.text;
 }
 if(!id||typeof answer!=='string'||!answer.trim())throw Error('Provider result unavailable');return {id,answer:answer.trim().replace(/[\x00-\x1f\x7f]+/g,' ').slice(0,500)};
}
async function run(provider,id,workspace,prompt,launch=spawn,guard=()=>{}) {
 const dir=realpathSync(workspace);if(!statSync(dir).isDirectory())throw Error('Workspace unavailable');if(typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>8192)throw Error('Invalid prompt');
 const [bin,args]=command(provider,id);const env={};for(const k of ['PATH','HOME','USERPROFILE','SYSTEMROOT','TEMP','TMP','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k];
 return await new Promise((resolve,reject)=>{const child=launch(bin,args,{cwd:dir,env,stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true});let out='',done=false;const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);clearInterval(watch);if(error)reject(error);else resolve(value)};const timer=setTimeout(()=>{child.kill();finish(Error('Provider timed out'))},120000);const watch=setInterval(()=>{try{guard()}catch{child.kill();finish(Error('Device revoked'))}},500);child.stdout.on('data',data=>{out+=data;if(Buffer.byteLength(out)>1048576){child.kill();finish(Error('Provider output exceeded limit'));}});child.stderr.resume();child.on('error',()=>finish(Error('Provider unavailable')));child.on('close',code=>{if(code!==0)return finish(Error('Provider failed'));try{finish(null,parse(provider,out,id))}catch{finish(Error('Provider result unavailable'))}});child.stdin.on('error',()=>{});child.stdin.end(prompt);});
}

function safeSummary(value){if(typeof value!=='string')return undefined;const text=value.trim().replace(/[\x00-\x1f\x7f]+/g,' ');if(!text||text.length>500||/(?:https?:\/\/|\b[^\s@]+@[^\s@]+\b|(?:[A-Za-z]:)?[\\/][^\s]+|\b(?:password|secret|token|api[ _-]?key|private[ _-]?key|credential)\b|\b[0-9]{10,}\b)/i.test(text))return undefined;return text;}
function providerFor(state,persist,launch,guard) {
 return {
  async snapshot(sessionId,generation) {if(state.revoked||sessionId!==state.sessionId||generation!==state.generation)throw Error('Stale binding');return {sessionId,generation,state:'running',canFollowUp:state.grant==='followup',...(state.shareAnswers&&state.lastAnswer?{summary:state.lastAnswer}:{})};},
  async acceptIfGeneration({sessionId,expectedGeneration,message,idempotencyKey}) {
   if(state.revoked||state.grant!=='followup'||sessionId!==state.sessionId||expectedGeneration!==state.generation)throw Error('Stale binding');
   state.requests??={};const old=state.requests[idempotencyKey];
   if(old){if(old.message!==message)throw Error('Conflicting request');return {kind:'replayed',sessionId,generation:expectedGeneration,idempotencyKey,requestId:old.requestId};}
   if(Object.keys(state.requests).length>=1000||Object.values(state.requests).some(x=>x.status==='running'))throw Error('Session busy');
   const requestId=randomUUID();state.requests[idempotencyKey]={message,requestId,status:'running'};persist(state);
   setImmediate(async()=>{try{const result=await run(state.provider,state.providerId,state.workspace,message,launch,guard);state.providerId=result.id;state.requests[idempotencyKey].status='completed';state.lastAnswer=state.shareAnswers?safeSummary(result.answer):undefined;state.outbox??=[];state.outbox.push({id:randomUUID(),kind:'completed',occurredAt:new Date().toISOString()});persist(state);}catch{state.requests[idempotencyKey].status='failed';state.outbox??=[];state.outbox.push({id:randomUUID(),kind:'failed',occurredAt:new Date().toISOString()});try{persist(state)}catch{}}});
   return {kind:'accepted',sessionId,generation:expectedGeneration,idempotencyKey,requestId};
  }
 };
}
async function execute(state,request,persist,launch,guard){const sdk=require(require('node:fs').existsSync(require('node:path').join(__dirname,'vendor','agent-sdk.cjs')) ? './vendor/agent-sdk.cjs' : '../agent-sdk/index.cjs');return sdk.execute(state,request,providerFor(state,persist,launch,guard));}
module.exports={command,parse,run,execute,providerFor,safeSummary};

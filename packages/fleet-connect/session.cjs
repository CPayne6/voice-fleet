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
async function run(provider,id,workspace,prompt,launch=spawn) {
 const dir=realpathSync(workspace);if(!statSync(dir).isDirectory())throw Error('Workspace unavailable');if(typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>8192)throw Error('Invalid prompt');
 const [bin,args]=command(provider,id);const env={};for(const k of ['PATH','HOME','USERPROFILE','SYSTEMROOT','TEMP','TMP','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k];
 return await new Promise((resolve,reject)=>{const child=launch(bin,args,{cwd:dir,env,stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true});let out='',done=false;const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);if(error)reject(error);else resolve(value)};const timer=setTimeout(()=>{child.kill();finish(Error('Provider timed out'))},120000);child.stdout.on('data',data=>{out+=data;if(Buffer.byteLength(out)>1048576){child.kill();finish(Error('Provider output exceeded limit'));}});child.stderr.resume();child.on('error',()=>finish(Error('Provider unavailable')));child.on('close',code=>{if(code!==0)return finish(Error('Provider failed'));try{finish(null,parse(provider,out,id))}catch{finish(Error('Provider result unavailable'))}});child.stdin.on('error',()=>{});child.stdin.end(prompt);});
}
async function execute(state,request,persist,launch) {
 if(!request||request.sessionId!==state.sessionId||request.generation!==state.generation||state.revoked)throw Error('Stale binding');
 if(request.op==='progress')return {sessionId:state.sessionId,generation:state.generation,state:'running',canFollowUp:state.grant==='followup',summary:'Local session connected.'};
 if(request.op!=='followup'||state.grant!=='followup'||!/^[-A-Za-z0-9._]{1,128}$/.test(request.idempotencyKey)||typeof request.message!=='string'||/\b(?:approv(?:e|es|ed|ing|al|als)|authori[sz](?:e|es|ed|ing|ation)|force[\s-]*push)\b|(?:^|\s)--force(?:-with-lease)?\b/i.test(request.message))throw Error('Follow-up denied');
 state.requests??={};const prior=state.requests[request.idempotencyKey];if(prior){if(prior.message!==request.message)throw Error('Conflicting request');if(!prior.result)throw Error('Previous request outcome unknown');return prior.result;}
 if(Object.keys(state.requests).length>=1000)throw Error('Request limit reached');
 const requestId=randomUUID();state.requests[request.idempotencyKey]={message:request.message};persist(state);
 const result=await run(state.provider,state.providerId,state.workspace,request.message,launch);state.providerId=result.id;
 const value={sessionId:state.sessionId,generation:state.generation,idempotencyKey:request.idempotencyKey,requestId,response:result.answer};state.requests[request.idempotencyKey].result=value;persist(state);return value;
}
module.exports={command,parse,run,execute};

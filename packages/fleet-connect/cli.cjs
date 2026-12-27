#!/usr/bin/env node
'use strict';
const {spawn}=require('node:child_process');
const {realpathSync,statSync,existsSync,renameSync}=require('node:fs');
const {dirname,join}=require('node:path');
const {randomUUID}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {enroll,origin}=require('./enroll.cjs');
const {store,load,mutate,acquire,defaultPath}=require('./state.cjs');
const {execute,run,safeSummary}=require('./session.cjs');
function browser(url){const cmd=process.platform==='win32'?['rundll32.exe',['url.dll,FileProtocolHandler',url]]:process.platform==='darwin'?['open',[url]]:['xdg-open',[url]];const child=spawn(cmd[0],cmd[1],{stdio:'ignore',detached:true,windowsHide:true});child.on('error',()=>{});child.unref();}
async function post(base,route,body,proof,fetcher=fetch){
 if(!/^\/api\/devices\/[a-f0-9-]{36}\/bindings\/[a-f0-9-]{36}\/(?:poll-operations|result|events|delayed-events|authorize|delegates|delegate|check-delegation|finish-delegation)$/i.test(route))throw Error('Invalid route');
 const r=await fetcher(new URL(route,origin(base)),{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+proof},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!r.ok){const error=Error(r.status===401||r.status===403?'Device authorization denied':'Device service unavailable');error.status=r.status;throw error;}
 const text=await r.text();if(Buffer.byteLength(text)>16384)throw Error('Invalid response');return JSON.parse(text);
}
function denyBinding(file,id){mutate(file,state=>{state.bindings=state.bindings.filter(x=>x.id!==id);if(!state.bindings.length)state.revoked=true;});}
function canonical(agents){return agents.map(({provider,workspace,displayName,allowEdits})=>({provider,workspace,displayName,allowEdits:allowEdits===true})).sort((a,b)=>a.displayName.localeCompare(b.displayName));}
function sameConnection(state,base,ownerOrigin,agents,shareAnswers){
 if(state.origin!==origin(base).origin||state.ownerOrigin!==origin(ownerOrigin).origin)return false;
 const saved=state.pending?state.agents:state.bindings;
 if(!Array.isArray(saved)||JSON.stringify(canonical(saved))!==JSON.stringify(canonical(agents)))return false;
 return state.pending ? (state.shareAnswers??false)===shareAnswers : saved.every(x=>(x.shareAnswers??false)===shareAnswers);
}
function retire(file,state){
 const expired=state.pending && Number.isFinite(Date.parse(state.pending.response?.expiresAt)) && Date.parse(state.pending.response.expiresAt)<=Date.now();
 if(!state.revoked&&!expired)throw Error('Revoke this device locally and in Fleet before replacement.');
 const release=acquire(file+'.lock');let unlock;try{unlock=acquire(file+'.mutex');const current=load(file);if(JSON.stringify(current)!==JSON.stringify(state))throw Error('Device state changed');renameSync(file,join(dirname(file),'.retired-'+randomUUID()+'.json'));}finally{if(unlock)unlock();release();}
}
function markInterrupted(file){mutate(file,state=>{if(state.revoked||!Array.isArray(state.bindings))throw Error('Device unavailable');for(const binding of state.bindings){for(const request of Object.values(binding.requests||{})){if(request.status==='running'){request.status='unknown';binding.interrupted=true;delete binding.lastAnswer;delete binding.lastEditStatus;}}}});}
function eventFresh(event,now=Date.now()){const when=Date.parse(event?.occurredAt);return Number.isFinite(when)&&when<=now+30000&&when>=now-270000;}
const delayedRetry=new Map(),delayedInFlight=new Set();
function delayedEligible(event,now=Date.now()){const when=Date.parse(event?.occurredAt);return ['completed','failed'].includes(event?.kind)&&Number.isFinite(when)&&when<=now+30000&&when>=now-24*60*60*1000;}
function removeEvent(file,id,eventId){mutate(file,state=>{if(state.revoked)throw Error('Locally revoked');const binding=state.bindings.find(x=>x.id===id);if(!binding)throw Error('Binding removed');binding.outbox=(binding.outbox||[]).filter(x=>x.id!==eventId);});}
// Only explicit user speech selects a worker. Neither provider replies nor worker text can initiate delegation.
async function managedAnswer(message,call,localAnswer,wait=sleep) {
 message=message.trim().replace(/^(?:(?:please|could you|can you|would you)[,\s]+)+/i,'');
 const instruction=/^(?:ask|tell) ([a-z][a-z0-9-]{0,31}) to\s+(.+)$/i.exec(message);
 if(!instruction) {
  if(/^(?:ask|tell|delegate|assign)\b/i.test(message))return 'Name one agent. Try ask Atlas to check the tests.';
  return await localAnswer();
 }
 const name=instruction[1].toLowerCase(),work=instruction[2].trim();
 if(!work || /\b(?:ask|tell) [a-z0-9-]+ to\b/i.test(work))return 'Please give one instruction at a time.';
 const {version,agents}=await call('delegates',{});
 if(!version || !Array.isArray(agents) || agents.length>20)throw Error('Invalid delegation grant');
 const matches=agents.filter(agent=>agent.displayName===name);
 if(matches.length!==1)return 'Choose one uniquely named approved agent.';
 const {targetBindingId,expectedSessionId,expectedGeneration}=matches[0];
 if(![targetBindingId,expectedSessionId,expectedGeneration].every(v=>typeof v==='string'&&v.trim()))throw Error('Invalid target');
 const target={version,targetBindingId,expectedSessionId,expectedGeneration,requestId:randomUUID()};
 const match=result=>result?.requestId===target.requestId && result.targetBindingId===targetBindingId &&
   result.sessionId===expectedSessionId && result.generation===expectedGeneration;
 const ack=await call('delegate',{...target,instruction:work});
 if(!match(ack) || ack.status!=='accepted')throw Error('Unconfirmed delegation');
 for(let i=0;i<40;i++) {
  await wait(1500);
  const result=await call('check-delegation',target);
  if(!match(result))throw Error('Unconfirmed result');
  if(result.status==='failed')return name+' reported a failure.';
  if(result.status==='completed'){
   const reply=safeSummary(result.reply);
   return reply ? name+': '+reply.slice(0,490-name.length) : name+' reported completion.';
  }
  if(result.status!=='running')break;
 }
 return 'I could not confirm the outcome from '+name+'.';
}

async function acceptManager({active,item,send,current,base,persist,guard,enabled}) {
 const key=item.idempotencyKey;
 if(active.grant!=='followup'||active.interrupted||typeof key!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(key)||
    typeof item.message!=='string'|| !item.message.trim() || item.message.length>2000 || /[\x00-\x1f\x7f]/.test(item.message) ||
    /\b(?:approv\w*|authori[sz]\w*|force[\s-]*push)\b/i.test(item.message))throw Error('Invalid manager turn');
 active.requests??={};
 if(active.requests[key]||Object.keys(active.requests).length>=1000||Object.values(active.requests).some(r=>r.status==='running'))
  throw Error('Manager turn unavailable');
 const scope={sessionId:active.sessionId,generation:active.generation},receipt=randomUUID();
 active.requests[key]={requestId:receipt,status:'running'};
 active.lastWorkKey=key;active.lastAnswer=undefined;active.lastEditStatus=undefined;active.turnState='running';
 persist(active);
 const call=async(path,body)=>{
  guard();
  const value=await send(current.origin,base+'/'+path,{...scope,receipt,...body},current.proof);
  guard();
  return value;
 };
 try {
  guard();
  await send(current.origin,base+'/result',{...scope,requestId:item.id,
   result:{...scope,idempotencyKey:key,requestId:receipt}},current.proof);
 } catch(error) {
  active.requests[key].status='unknown';active.interrupted=true;persist(active);
  throw error;
 }
 // Return to polling immediately so a child sharing this process can receive its assignment.
 void (async()=>{
  let answer;
  try {
   await call('delegates',{}); // Revalidate the live manager turn before dispatching anything.
   answer=enabled ? await managedAnswer(item.message,call,async()=>{
    const result=await run(active.provider,active.providerId,active.workspace,item.message,undefined,guard);
    active.providerId=result.id;
    return result.answer;
   }) : 'Enable manager mode in the local connector first.';
   active.requests[key].status='completed';
  } catch {
   active.requests[key].status='unknown';
   answer='I could not confirm the result. Check the session before trying again.';
  }
  guard();
  active.turnState=active.requests[key].status;
  persist(active);
  const shared=active.shareAnswers && safeSummary(answer);
  await call('finish-delegation',shared?{answer:shared}:{});
 })().catch(()=>{}); // No retries or account-wide outbox for private phone replies.
}

// Keep the structured workspace status for older clients, but never read "file(s)" aloud.
function spokenResult(binding){
 if(!binding.lastEditStatus)return safeSummary(binding.lastAnswer);
 const edit=/^Workspace edit checked: ([1-8]) file\(s\)\. Git diff check passed\. JavaScript syntax checked: ([0-8]) file\(s\)\.$/.exec(binding.lastEditStatus);
 if(!edit || Number(edit[2])>Number(edit[1]))return;
 const count=n=>n==='1'?'one file':n+' files';
 return 'Updated '+count(edit[1])+'. Git diff check passed.'+
   (edit[2]==='0'?'':' JavaScript syntax checked for '+count(edit[2])+'.');
}

async function runOnce(file,memberId,send=post,executeFn=execute,externalGuard=()=>{},managerEnabled=false){
 externalGuard();
 const current=load(file);if(current.revoked)throw Error('Locally revoked');const active=current.bindings.find(x=>x.id===memberId);if(!active)return;
 const base='/api/devices/'+current.id+'/bindings/'+active.id;
 for(const event of active.outbox||[]){
  const fresh=eventFresh(event),delayed=!fresh&&delayedEligible(event);if(!fresh&&!delayed){removeEvent(file,active.id,event.id);continue;}
  const retryKey=current.id+':'+active.id;if(delayed&&(delayedRetry.get(retryKey)||0)>Date.now())continue;
  const payload={sessionId:active.sessionId,generation:active.generation,...event};
  if(delayed){if(!delayedInFlight.has(retryKey)){delayedInFlight.add(retryKey);delayedRetry.set(retryKey,Date.now()+60000);void (async()=>{try{await send(current.origin,base+'/delayed-events',payload,current.proof);removeEvent(file,active.id,event.id);delayedRetry.delete(retryKey);}catch(error){if([400,401,403,409,410,422].includes(error.status)){try{removeEvent(file,active.id,event.id);}catch{}}}finally{delayedInFlight.delete(retryKey);}})();}continue;}
  try{try{await send(current.origin,base+'/events',payload,current.proof);}catch(error){if(error.status!==400||!['edit_checked_js','edit_checked','edit_unavailable'].includes(event.result))throw error;const {result,...legacy}=payload;await send(current.origin,base+'/events',legacy,current.proof);}removeEvent(file,active.id,event.id);}catch(error){if([400,401,403,404,409,410,422].includes(error.status)){removeEvent(file,active.id,event.id);continue;}throw error;}
 }
 let item;try{item=(await send(current.origin,base+'/poll-operations',{sessionId:active.sessionId,generation:active.generation},current.proof)).request;}catch(error){if(error.status===401||error.status===403){denyBinding(file,active.id);return;}throw error;}
 if(!item)return;
 if(typeof item.id!=='string'||item.id.length>64||item.sessionId!==active.sessionId||item.generation!==active.generation)throw Error('Stale binding');
 if(active.interrupted&&item.op!=='progress')return;
 const check=latest=>{if(latest.revoked||latest.id!==current.id||latest.origin!==current.origin||latest.proof!==current.proof)throw Error('Stale binding');const binding=latest.bindings.find(x=>x.id===active.id);if(!binding||['sessionId','generation','provider','workspace','grant','shareAnswers','allowEdits'].some(key=>binding[key]!==active[key]))throw Error('Stale binding');return binding;};
 const persist=updated=>mutate(file,latest=>{externalGuard();const binding=check(latest);const i=latest.bindings.indexOf(binding);latest.bindings[i]={...binding,lastWorkKey:updated.lastWorkKey,requests:updated.requests,providerId:updated.providerId,outbox:updated.outbox,lastAnswer:updated.lastAnswer,lastEditStatus:updated.lastEditStatus,turnState:updated.turnState,interrupted:updated.interrupted};});
 const guard=()=>{externalGuard();check(load(file));};
 const busy=executeFn===execute && Object.values(active.requests||{}).some(r=>r.status==='running');
 // Reject a racing second turn without terminating polling for the entire device.
 if(item.op==='followup' && busy)return;
 if(item.op==='followup' && item.managerVoice===true && executeFn===execute) {
  if(active.requests?.[item.idempotencyKey])return;
  return acceptManager({active,item,send,current,base,persist,guard,enabled:managerEnabled===true});
 }
 const sameMap=(a,b)=>JSON.stringify(Object.entries(a||{}).sort())===JSON.stringify(Object.entries(b||{}).sort());
 let editCapability;
 if(item.op==='followup'&&active.allowEdits===true&&active.grant==='followup'){
  const {createEditCapability}=require('./workspace-edits.cjs');
  const immutable=latest=>{if(latest.id!==current.id||latest.origin!==current.origin||latest.proof!==current.proof)throw Error('Stale binding');const binding=latest.bindings.find(x=>x.id===active.id);if(!binding||['sessionId','generation','provider','workspace'].some(key=>binding[key]!==active[key]))throw Error('Stale binding');return binding;};
  const authorize=async()=>{guard();const result=await send(current.origin,base+'/authorize',{sessionId:active.sessionId,generation:active.generation},current.proof);guard();return result?.sessionId===active.sessionId&&result?.generation===active.generation&&result?.grant==='followup';};
  const loadOwnership=async({connectionId,workspace,rollback})=>{if(connectionId!==active.id||workspace!==active.workspace)throw Error('Stale workspace');const latest=load(file);return (rollback?immutable(latest):check(latest)).workspaceOwnership||{};};
  const saveOwnership=async({connectionId,workspace,files,expected,rollback})=>{if(connectionId!==active.id||workspace!==active.workspace)throw Error('Stale workspace');mutate(file,latest=>{const binding=rollback?immutable(latest):check(latest);if(!sameMap(binding.workspaceOwnership,expected))throw Error('Ownership changed');binding.workspaceOwnership=files;});return true;};
  editCapability=createEditCapability({workspace:active.workspace,connectionId:active.id,allowEdits:true,grant:active.grant,authorize,loadOwnership,saveOwnership});
 }
 if(item.op==='followup')active.lastWorkKey=item.idempotencyKey;
 const result=active.interrupted?{sessionId:active.sessionId,generation:active.generation,state:'waiting',canFollowUp:false,summary:'Local session outcome is unknown. Revoke and reconnect before sending another task.'}:await executeFn(active,item,persist,undefined,guard,undefined,editCapability);
 if(item.op==='progress' && busy)result.canFollowUp=false;
 if(item.op==='progress' && typeof item.delegationKey==='string' && /^delegate-[a-f0-9]{64}$/.test(item.delegationKey)){
  const current=check(load(file)), key=item.delegationKey;
  const record=current.requests?.[key]??current.existingRequests?.[key];
  if(record && ['completed','failed','running','unknown'].includes(record.status)){
   result.delegationKey=key;
   result.delegationState=current.existingBusy&&current.lastWorkKey===key?'running':record.status;
   if(current.shareAnswers && current.lastWorkKey===key && record.status==='completed'){
    const summary=spokenResult(current);
    if(summary)result.delegationReply=summary;
   }
  }
 }
 guard();try{await send(current.origin,base+'/result',{sessionId:active.sessionId,generation:active.generation,requestId:item.id,result},current.proof);}catch(error){if([400,401,403,404,409,410,422].includes(error.status))return;throw error;}
}
async function main(args){
 const file=defaultPath();if(args[0]==='revoke'){mutate(file,s=>{s.revoked=true});console.log('Local device revoked. Revoke it in Fleet to revoke the server grant too.');return;}
 if(args[0]==='connect'){
  const [base,ownerOrigin,...rest]=args.slice(1),noBrowser=rest.includes('--no-browser'),shareAnswers=rest.includes('--share-answers'),replace=rest.includes('--replace');
  const terms=[],editAliases=[];for(let i=0;i<rest.length;i++){if(rest[i]==='--allow-edits'){if(!rest[i+1]||rest[i+1].startsWith('--'))throw Error('Specify an alias after --allow-edits');editAliases.push(rest[++i]);}else if(!['--no-browser','--share-answers','--replace'].includes(rest[i]))terms.push(rest[i]);}
  if(!base||!ownerOrigin||terms.length<3||terms.length%3||terms.length>30||new Set(editAliases).size!==editAliases.length)throw Error('Use connect DEVICE_ORIGIN OWNER_ORIGIN PROVIDER WORKSPACE ALIAS [PROVIDER WORKSPACE ALIAS ...] [--allow-edits ALIAS] [--no-browser] [--share-answers] [--replace]');
  const agents=[];for(let i=0;i<terms.length;i+=3){const [provider,workspace,displayName]=terms.slice(i,i+3),dir=realpathSync(workspace);if(!statSync(dir).isDirectory())throw Error('Workspace unavailable');agents.push({provider,workspace:dir,displayName,allowEdits:editAliases.includes(displayName)});}
  if(editAliases.some(alias=>!agents.some(agent=>agent.displayName===alias)))throw Error('Edit alias must name a selected workspace');
  let previous=existsSync(file)?load(file):undefined;
  if(replace){if(!previous)throw Error('No device to replace');retire(file,previous);previous=undefined;console.log('Previous local state was retained privately. Ensure the old server grant is revoked.');}
  if(previous?.revoked)throw Error('Locally revoked. Use --replace after revoking the old Fleet grant.');
  if(previous&&!sameConnection(previous,base,ownerOrigin,agents,shareAnswers))throw Error('Connection details changed. Revoke the old grant and use --replace.');
  if(previous&&!previous.pending)return main(['run']);
  let opened=false;const onPending=pending=>{if(!previous)store(file,{origin:origin(base).origin,ownerOrigin:origin(ownerOrigin).origin,agents,shareAnswers,pending,revoked:false},{create:true});};
  const binding=await enroll({base,ownerOrigin,agents,pending:previous?.pending,onPending,qr:url=>{try{require('qrcode-terminal').generate(url,{small:true})}catch{}if(!noBrowser&&!opened){opened=true;browser(url);}},show:console.log});
  binding.bindings=binding.bindings.map(member=>({...member,shareAnswers,workspace:agents.find(a=>a.displayName===member.displayName).workspace,allowEdits:agents.find(a=>a.displayName===member.displayName).allowEdits}));store(file,{...binding,revoked:false});console.log('Device connected.');return main(['run']);
 }
 if(args[0]!=='run'||args.length>2||(args.length===2&&args[1]!=='--manager'))throw Error('Use connect, run, or revoke');
 const release=acquire(file+'.lock');try{markInterrupted(file);while(true){const root=load(file);if(root.revoked)throw Error('Locally revoked');for(const member of root.bindings){try{await runOnce(file,member.id,post,execute,undefined,args.includes('--manager'));}catch(error){if(error instanceof TypeError||error.name==='TimeoutError'||error.status===429||error.status>=500)continue;throw error;}}await sleep(2000);}}finally{release();}
}
if(require.main===module)main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1});
module.exports={main,post,denyBinding,sameConnection,retire,markInterrupted,eventFresh,delayedEligible,runOnce,managedAnswer,acceptManager};

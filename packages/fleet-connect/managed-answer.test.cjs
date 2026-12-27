'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {managedAnswer,acceptManager}=require('./cli.cjs');

const target={displayName:'atlas',targetBindingId:'t',expectedSessionId:'s',expectedGeneration:'g'};
const wait=async()=>{};
const unexpected=()=>assert.fail('unexpected action');
test('only one approved destination can receive an explicit user assignment',async()=>{
 for(const agents of [[],[target,target]]){
  const result=await managedAnswer('please ask atlas to help',async op=>{
   assert.equal(op,'delegates');
   return {version:'v',agents};
  },unexpected,wait);
  assert.match(result,/uniquely named/);
 }
 assert.match(await managedAnswer('ask atlas to tell beta to help',unexpected,unexpected,wait),/one instruction/);
 assert.equal(await managedAnswer('how are you',unexpected,async()=>'ask atlas to help',wait),'ask atlas to help');
});
test('manager never substitutes a receipt, failed work, stale answer or sensitive reply for a confirmed answer',async()=>{
 for(const status of ['running','unknown','failed','wrong','completed']){
  const result=managedAnswer('tell atlas to check',async(op,body)=>{
   if(op==='delegates')return {version:'v',agents:[target]};
   const identity={requestId:body.requestId,targetBindingId:'t',sessionId:'s',generation:'g'};
   if(op==='delegate')return {...identity,status:'accepted',reply:'premature'};
   return {...identity,status,...(status==='wrong'?{generation:'bad',status:'completed'}:{}),reply:'password 123'};
  },unexpected,wait);
  if(status==='wrong')await assert.rejects(result,/Unconfirmed/);
  else assert.match(await result,status==='failed'?/^atlas reported a failure\.$/:status==='completed'?/^atlas reported completion\.$/:/could not confirm/);
 }
});
test('lost acknowledgement blocks replay and revoked consent blocks the pending assignment',async()=>{
 const item={id:'req',message:'ask atlas to check',idempotencyKey:'a'};
 const args={enabled:true,item,persist:()=>{},current:{},guard:()=>{},base:''};
 const interrupted={grant:'followup'};
 await assert.rejects(acceptManager({...args,active:interrupted,send:async()=>{throw Error('lost');}}));
 assert.ok(interrupted.interrupted);
 await assert.rejects(acceptManager({...args,active:interrupted,send:unexpected}));
 const paths=[];
 let revoked=false;
 await acceptManager({...args,active:{grant:'followup'},guard:()=>{if(revoked)throw Error('revoked');},
  send:async(_origin,path)=>{paths.push(path);if(path==='/delegates')revoked=true;}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(paths,['/result','/delegates']);
});

test('checked edits require current work identity and answer sharing before a manager receives the result',async t=>{
 const {runOnce}=require('./cli.cjs'),{store}=require('./state.cjs');
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-delegate-check-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const key='delegate-'+'a'.repeat(64),prior='delegate-'+'b'.repeat(64);
 const file=path.join(root,'state');
 const lastEditStatus='Workspace edit checked: 1 file(s). Git diff check passed. JavaScript syntax checked: 1 file(s).';
 for(const [shareAnswers,delegationKey,expected,summary=lastEditStatus] of [
   [true,key,'Updated one file. Git diff check passed. JavaScript syntax checked for one file.'],
   [true,key,'Updated 2 files. Git diff check passed.','Workspace edit checked: 2 file(s). Git diff check passed. JavaScript syntax checked: 0 file(s).'],
   [true,key,undefined,'Unsupported local status'],
   [true,prior,undefined],[false,key,undefined]
 ]){
  const member={id:'binding',sessionId:'session',generation:'g',grant:'followup',allowEdits:true,shareAnswers,
   lastEditStatus:summary,lastWorkKey:key,requests:{[key]:{status:'completed'},[prior]:{status:'completed'}}};
  store(file,{origin:'https://device.invalid',proof:'fixture',id:'device',bindings:[member]},{create:!fs.existsSync(file)});
  let result;
  await runOnce(file,member.id,async(_origin,path,body)=>{
   if(path.endsWith('/poll-operations'))return {request:{id:'req',op:'progress',sessionId:'session',generation:'g',delegationKey}};
   assert.ok(path.endsWith('/result'));
   result=body.result;
  },async()=>({}));
  assert.equal(result.delegationReply,expected);
  assert.equal(result.delegationState,'completed');
 }
});

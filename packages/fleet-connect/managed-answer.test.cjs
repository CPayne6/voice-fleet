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

'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {mkdtempSync,rmSync,readFileSync,statSync}=require('node:fs');const {tmpdir}=require('node:os');const {join,resolve}=require('node:path');const {execFileSync}=require('node:child_process');const {pathToFileURL}=require('node:url');
test('reference provider persists bounded notes and idempotency with fixed session and permission', {skip:process.platform==='win32'},()=>{
 const home=mkdtempSync(join(tmpdir(),'fleet-reference-'));const module=resolve('examples/paired-agent/reference.mjs');const env={...process.env,HOME:home};
 const invoke=script=>JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',script],{env,encoding:'utf8'}));
 try {
  execFileSync(process.execPath,[module,'init','session-a','generation-a','followup'],{env});
  const url=pathToFileURL(module).href;
  const script=`import {acceptIfGeneration} from ${JSON.stringify(url)}; const r=await acceptIfGeneration({sessionId:'session-a',expectedGeneration:'generation-a',message:'Review login',idempotencyKey:'request-1'});console.log(JSON.stringify(r))`;
  const first=invoke(script),second=invoke(script);assert.equal(first.kind,'accepted');assert.equal(second.kind,'replayed');assert.equal(first.requestId,second.requestId);
  assert.throws(()=>invoke(script.replace('Review login','Other note')));
  assert.throws(()=>invoke(script.replace('generation-a','generation-b')));
  const state=JSON.parse(readFileSync(join(home,'.fleet-reference','notes.json'),'utf8'));assert.equal(state.notes.length,1);assert.equal(state.notes[0].message,'Review login');
  assert.equal(statSync(join(home,'.fleet-reference','notes.json')).mode & 0o077,0);
 } finally {rmSync(home,{recursive:true,force:true})}
});

test('read-only reference session never accepts follow-ups', {skip:process.platform==='win32'},()=>{
 const home=mkdtempSync(join(tmpdir(),'fleet-reference-read-'));const module=resolve('examples/paired-agent/reference.mjs');const env={...process.env,HOME:home};
 try{execFileSync(process.execPath,[module,'init','read-session','g1','read'],{env});const url=pathToFileURL(module).href;const script=`import {snapshot,acceptIfGeneration} from ${JSON.stringify(url)};const state=await snapshot('read-session','g1');if(state.canFollowUp)process.exit(2);try{await acceptIfGeneration({sessionId:'read-session',expectedGeneration:'g1',message:'note',idempotencyKey:'key'})}catch{process.exit(0)}process.exit(3)`;execFileSync(process.execPath,['--input-type=module','-e',script],{env});assert.equal(JSON.parse(readFileSync(join(home,'.fleet-reference','notes.json'),'utf8')).notes.length,0)}finally{rmSync(home,{recursive:true,force:true})}
});

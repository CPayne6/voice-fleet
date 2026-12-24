'use strict';
// Linux-only reference process: no network, with disposable state and JSON-line IPC.
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const readline=require('node:readline');
const root=process.argv[2];if(!root||!root.startsWith('/'))throw Error('Absolute Linux workspace path required');
const home=mkdtempSync(join(tmpdir(),'fleet-usb-reference-'));process.env.HOME=home;
const reference=join(root,'examples/paired-agent/reference.mjs');
const sdk=require(join(root,'packages/agent-sdk/index.cjs'));
const binding={id:'00000000-0000-4000-8000-000000000001',proof:'fixture-proof',sessionId:'notes-session',generation:'fixture-generation',grant:'followup'};
const pending=new Map();let next=0;const stop=new AbortController();
const output=value=>process.stdout.write(JSON.stringify(value)+'\n');
const lines=readline.createInterface({input:process.stdin});
const shutdown=()=>{stop.abort();for(const waiter of pending.values())waiter.reject(Error('Broker closed'));pending.clear();};
lines.on('line',line=>{let value;try{value=JSON.parse(line);}catch{return;}if(value.type==='stop'){shutdown();return;}if(value.type==='reply'){const waiter=pending.get(value.id);if(waiter){pending.delete(value.id);value.ok?waiter.resolve(value.value):waiter.reject(Error('Broker unavailable'));}}});
lines.on('close',shutdown);
const request=(route,body,proof)=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});output({type:'request',id,route,body,proof});});
(async()=>{try{
 execFileSync(process.execPath,[reference,'init',binding.sessionId,binding.generation,'followup'],{env:process.env,stdio:'ignore',timeout:10000});
 const provider=await import(pathToFileURL(reference).href);output({type:'ready'});
 await sdk.runAgent(request,binding,provider,stop.signal);
 }finally{lines.close();rmSync(home,{recursive:true,force:true,maxRetries:3});}})().catch(()=>{process.stderr.write('Reference fixture stopped.\n');process.exitCode=1;});

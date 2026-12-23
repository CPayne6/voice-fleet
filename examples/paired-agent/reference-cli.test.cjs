'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {createServer}=require('node:http');const {mkdtempSync,writeFileSync,rmSync,readFileSync}=require('node:fs');const {tmpdir}=require('node:os');const {join,resolve}=require('node:path');const {spawn,execFileSync}=require('node:child_process');const {once}=require('node:events');
test('reference CLI enrolls, claims and saves one note through loopback', {skip:process.platform==='win32',timeout:20000}, async()=>{
 const home=mkdtempSync(join(tmpdir(),'fleet-cli-'));const env={...process.env,HOME:home};const agent=resolve('examples/paired-agent/agent.cjs'),provider=resolve('examples/paired-agent/reference.mjs');const id='00000000-0000-4000-8000-000000000001';let proof='',result;let resolveResult;const delivered=new Promise(r=>resolveResult=r);let sent=false;
 const server=createServer(async(req,res)=>{const parts=[];for await(const chunk of req)parts.push(chunk);const body=JSON.parse(Buffer.concat(parts).toString());res.setHeader('content-type','application/json');
  if(req.url==='/api/pairing/start'){proof=body.proof;return res.end(JSON.stringify({id,code:'abcd-abcd',expiresAt:'2030-01-01T00:00:00Z'}))}
  if(req.url===`/api/pairing/${id}/claim`){assert.equal(body.proof,proof);return res.end(JSON.stringify({id,sessionId:'notes',generation:'g1',grant:'followup'}))}
  if(req.url===`/api/paired/${id}/poll`){if(!sent){sent=true;return res.end(JSON.stringify({request:{id:'operation-1',op:'followup',sessionId:'notes',generation:'g1',message:'Remember the login form',idempotencyKey:'note-1'}}))}return res.end(JSON.stringify({request:null}))}
  if(req.url===`/api/paired/${id}/result`){result=body.result;res.end('{}');resolveResult();return}res.writeHead(404).end('{}');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));let child;
 try {
  execFileSync(process.execPath,[provider,'init','notes','g1','followup'],{env});
  const config=join(home,'config.json');writeFileSync(config,JSON.stringify({origin:`http://127.0.0.1:${server.address().port}`,clientId:'fixture-id',clientSecret:'fixture-secret',displayName:'notes',sessionId:'notes',generation:'g1',stateFile:join(home,'binding.json'),providerModule:provider}),{mode:0o600});
  const run=async action=>{const p=spawn(process.execPath,[agent,action,config],{env,stdio:['ignore','pipe','pipe']});let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);const [code]=await once(p,'close');assert.equal(code,0,err);return out};
  assert.match(await run('enroll'),/Pairing code:/);assert.match(await run('claim'),/Pairing claimed/);
  child=spawn(process.execPath,[agent,'run',config],{env,stdio:['ignore','pipe','pipe']});let errors='';child.stderr.on('data',x=>errors+=x);await Promise.race([delivered,once(child,'exit').then(([code])=>{throw Error('Agent exited '+code+': '+errors)})]);assert.equal(result.response,'Saved your note locally.');const state=JSON.parse(readFileSync(join(home,'.fleet-reference','notes.json'),'utf8'));assert.equal(state.notes[0].message,'Remember the login form');
 }finally{if(child && child.exitCode===null){const done=once(child,'exit');child.kill();await done}await new Promise(r=>server.close(r));rmSync(home,{recursive:true,force:true})}
});

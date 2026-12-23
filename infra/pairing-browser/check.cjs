'use strict';
// Local-only acceptance: actual Nest routes, broker, SDK agent and reference provider.
// The loopback proxy simulates Cloudflare Access identity, not pairing or instructions.
const assert=require('node:assert/strict');
const {createServer,request}=require('node:http');
const {mkdtempSync,rmSync,writeFileSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');const {join,resolve}=require('node:path');
const {spawn,execFileSync}=require('node:child_process');const {once}=require('node:events');
const {createRequire}=require('node:module');
for(const key of Object.keys(process.env))if(/^(?:PG|CF_ACCESS_|FLEET_|LIVEKIT_)/.test(key))delete process.env[key];
process.env.CF_ACCESS_TEAM='fixture';process.env.CF_ACCESS_OWNER='owner@example.invalid';process.env.FLEET_PLUGIN_OWNER_SUB='owner';
const controlRequire=createRequire(resolve('apps/control/package.json'));
const {PGlite}=controlRequire('@electric-sql/pglite');const {chromium}=controlRequire('playwright-core');
const {migrate}=require('../../apps/control/dist/database');const {JobStore}=require('../../apps/control/dist/jobs');const {createApp}=require('../../apps/control/dist/main');
const agent=resolve('examples/paired-agent/agent.cjs'),provider=resolve('examples/paired-agent/reference.mjs');
async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${server.address().port}`;}
function proxyTo(target){return createServer((req,res)=>{
 if(req.url==='/__fixture/sign-in'&&req.method==='GET'){res.writeHead(200,{'content-type':'text/html'});return res.end('<!doctype html><title>Fixture sign in</title><form method="post"><button>Sign in as fixture owner</button></form>');}
 if(req.url==='/__fixture/sign-in'&&req.method==='POST'){res.writeHead(303,{'set-cookie':'fixture-owner=1; HttpOnly; SameSite=Strict; Path=/','location':'/login.html'});return res.end();}
 const headers={...req.headers};delete headers['cf-access-jwt-assertion'];
 if(headers['cf-access-client-id']==='fixture-client'&&headers['cf-access-client-secret']==='fixture-secret')headers['cf-access-jwt-assertion']='agent-fixture';
 else if((headers.cookie||'').split(';').some(x=>x.trim()==='fixture-owner=1'))headers['cf-access-jwt-assertion']='owner-fixture';
 const upstream=request(target+req.url,{method:req.method,headers},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(upstream);
 });}
async function command(action,config,env){const child=spawn(process.execPath,[agent,action,config],{env,stdio:['ignore','pipe','pipe'],timeout:20000});let out='',err='';child.stdout.on('data',x=>out+=x);child.stderr.on('data',x=>err+=x);const [code]=await once(child,'close');if(code!==0)throw Error(`Agent ${action} failed: ${err.slice(0,500)}`);return out;}
async function scenario(browser,origin,name,viewport){
 const home=mkdtempSync(join(tmpdir(),'fleet-browser-')),env={...process.env,HOME:home};const config=join(home,'agent.json');let child,context;
 try{
  execFileSync(process.execPath,[provider,'init',name+'-session',name+'-generation','followup'],{env,stdio:'ignore',timeout:20000});
  writeFileSync(config,JSON.stringify({origin,clientId:'fixture-client',clientSecret:'fixture-secret',displayName:name,sessionId:name+'-session',generation:name+'-generation',stateFile:join(home,'binding.json'),providerModule:provider}),{mode:0o600,flag:'wx'});
  const output=await command('enroll',config,env),match=/Pairing code:\s*([^\s]+)/.exec(output);assert.ok(match,'agent returned a pairing code');
  context=await browser.newContext({viewport});const page=await context.newPage();page.setDefaultTimeout(12000);
  await page.route(url=>url.origin!==origin,route=>route.abort());
  await page.goto(origin+'/__fixture/sign-in');await page.getByRole('button',{name:'Sign in as fixture owner'}).click();
  await page.getByRole('heading',{name:'Paired agents'}).waitFor();await page.getByLabel('Temporary code').fill(match[1]);await page.getByRole('button',{name:'Review',exact:true}).click();
  await page.getByRole('heading',{name:'Review agent'}).waitFor();assert.equal(await page.getByLabel('Read-only').isChecked(),true);
  await page.getByLabel('Read and send follow-up instructions').check();await page.getByRole('button',{name:'Grant access'}).click();
  await command('claim',config,env);child=spawn(process.execPath,[agent,'run',config],{env,stdio:['ignore','ignore','pipe']});let stderr='';child.stderr.on('data',x=>stderr+=x);
  const binding=JSON.parse(readFileSync(join(home,'binding.json'),'utf8'));assert.equal(binding.sessionId,name+'-session');assert.equal(binding.generation,name+'-generation');
  const row=page.locator('li').filter({hasText:name}).first();await row.getByText(name+'-session - generation '+name+'-generation',{exact:true}).waitFor();await row.getByRole('button',{name:'Message agent'}).waitFor();
  await row.getByRole('button',{name:'Message agent'}).click();await page.getByRole('heading',{name:'Send an instruction'}).waitFor();
  const message='Remember the login form';await page.getByRole('textbox',{name:'Instruction',exact:true}).fill(message);const receipt=page.waitForResponse(response=>response.url()===origin+'/api/pairing/'+binding.id+'/instructions'&&response.request().method()==='POST');await page.getByRole('button',{name:'Send instruction'}).click();const response=await receipt;assert.equal(response.status(),200);const sent=response.request().postDataJSON(),received=await response.json();assert.equal(sent.sessionId,binding.sessionId);assert.equal(sent.generation,binding.generation);assert.equal(received.sessionId,binding.sessionId);assert.equal(received.generation,binding.generation);assert.equal(received.requestId,sent.requestId);assert.equal(received.reply,'Saved your note locally.');
  await page.getByRole('heading',{name:'Agent reply'}).waitFor();await page.getByText('Saved your note locally.',{exact:true}).waitFor();
  const notes=JSON.parse(readFileSync(join(home,'.fleet-reference','notes.json'),'utf8'));assert.equal(notes.sessionId,name+'-session');assert.equal(notes.notes.length,1);assert.equal(notes.notes[0].message,message);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await row.getByRole('button',{name:'Revoke'}).click();await page.getByText('No paired agents.').waitFor();
  const denied=await page.request.post(origin+'/api/pairing/'+binding.id+'/instructions',{headers:{origin},data:{sessionId:binding.sessionId,generation:binding.generation,instruction:'After revocation',requestId:'after-revoke'}});assert.equal(denied.status(),409);
  assert.equal(JSON.parse(readFileSync(join(home,'.fleet-reference','notes.json'),'utf8')).notes.length,1);
  if(child.exitCode!==null)throw Error('Reference agent exited: '+stderr.slice(0,500));
  console.log(`PASS ${name}: synthetic sign-in, owner approval, exact-session reply and revocation`);
 }finally{await context?.close();if(child&&child.exitCode===null){const done=once(child,'exit');child.kill();await done;}rmSync(home,{recursive:true,force:true});}
}
async function main(){
 if(process.platform==='win32')throw Error('Run this fixture in Linux: reference provider requires POSIX private file permissions.');
 process.env.CF_ACCESS_TEAM='fixture';process.env.CF_ACCESS_OWNER='owner@example.invalid';process.env.FLEET_PLUGIN_OWNER_SUB='owner';
 const db=new PGlite();let app,io,proxy,browser;
 try{await migrate(sql=>db.exec(sql));const owner=async token=>{if(token!=='owner-fixture')throw Error('denied');return 'owner';};const agentVerify=async token=>{if(token!=='agent-fixture')throw Error('denied');};({app,io}=await createApp(new JobStore(db),owner,'disabled',undefined,undefined,db,agentVerify));await app.listen(0,'127.0.0.1');proxy=proxyTo(await app.getUrl());const origin=await listen(proxy);browser=await chromium.launch({headless:true});await scenario(browser,origin,'phone',{width:390,height:844});await scenario(browser,origin,'desktop',{width:1280,height:900});}
 finally{await browser?.close();if(proxy)await new Promise(resolve=>proxy.close(resolve));await io?.close();await app?.close();await db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1});

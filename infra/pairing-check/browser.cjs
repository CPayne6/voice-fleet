'use strict';
const {createServer}=require('node:http');
const {readFile}=require('node:fs/promises');
const {resolve,extname,sep}=require('node:path');
const {createRequire}=require('node:module');
const assert=require('node:assert/strict');
const {chromium}=createRequire(resolve('apps/control/package.json'))('playwright-core');
async function main(){
 const root=resolve('apps/client/dist');
 const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname; const file=resolve(root,'.'+(path==='/'?'/index.html':path));if(!file.startsWith(root+sep))throw Error(); const bytes=await readFile(file);res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(file)]||'application/octet-stream'});res.end(bytes)}catch{res.writeHead(404);res.end()}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;let browser;
 try {browser=await chromium.launch({channel:'chrome',headless:true});for(const viewport of [{width:390,height:844},{width:1280,height:900}]){
  const context=await browser.newContext({viewport}),page=await context.newPage();let authenticated=true,available=true,paired=false,approved=false,revoked=false,previewCalls=0;
  await page.route('**/api/**',async route=>{const request=route.request(),path=new URL(request.url()).pathname;
   if(path==='/api/account')return route.fulfill({json:authenticated?{authenticated:true,email:'owner@example.invalid'}:{authenticated:false}});
   if(path==='/api/pairing'&&request.method()==='GET'&&!available)return route.fulfill({status:503,json:{}});
   if(path==='/api/pairing'&&request.method()==='GET')return route.fulfill({json:{pairs:paired?[{id:'p1',displayName:'Agent <script>',sessionId:'session-1',generation:1,grant:'followup',status:'claimed'}]:[]}});
   if(path==='/api/pairing/preview'){previewCalls++;const body=request.postDataJSON();if(body.code!=='TEST-CODE')return route.fulfill({status:400,json:{}});return route.fulfill({json:{id:'p1',displayName:'Agent <script>',sessionId:'session-1',generation:1,expiresAt:'2030-01-01T00:00:00Z'}})}
   if(path==='/api/pairing/p1/approve'){assert.equal(request.postDataJSON().grant,'followup');approved=true;paired=true;return route.fulfill({status:204})}
   if(path==='/api/pairing/p1/revoke'){revoked=true;paired=false;return route.fulfill({status:204})}
   return route.fulfill({status:404,json:{}});
  });await page.route(url=>url.origin!==origin,route=>route.abort());
  await page.goto(origin+'/login.html');await page.getByRole('heading',{name:'Paired agents'}).waitFor();
  await page.getByLabel('Temporary code').fill('bad');await page.getByRole('button',{name:'Review',exact:true}).click();await page.getByRole('alert').waitFor();assert.equal(approved,false);
  await page.getByLabel('Temporary code').fill('TEST-CODE');await page.getByRole('button',{name:'Review',exact:true}).click();await page.getByRole('heading',{name:'Review agent'}).waitFor();assert.equal(approved,false);assert.equal(await page.getByText('Agent <script>',{exact:true}).count(),1);
  assert.equal(await page.getByLabel('Read-only').isChecked(),true);await page.getByLabel('Read and send follow-up instructions').check();await page.getByRole('button',{name:'Grant access'}).click();await page.getByRole('button',{name:'Revoke'}).waitFor();assert.equal(approved,true);await page.getByRole('button',{name:'Revoke'}).click();await page.getByText('No paired agents.').waitFor();assert.equal(revoked,true);assert.equal(previewCalls,2);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);available=false;await page.goto(origin+'/login.html');await page.getByText('Pairing is unavailable or not configured on this server.').waitFor();assert.equal(await page.getByText('No paired agents.').count(),0);authenticated=false;await page.goto(origin+'/login.html');await page.getByText('No verified owner session is available.').waitFor();assert.equal(await page.getByRole('heading',{name:'Paired agents'}).count(),0);await context.close();
 } console.log('PASS: pairing owner review, explicit grant, revocation and denied session at phone and desktop sizes');}
 finally{await browser?.close();await new Promise(r=>server.close(r))}
}
main().catch(e=>{console.error(e);process.exitCode=1});

'use strict'
const {createServer}=require('node:http')
const {readFile}=require('node:fs/promises')
const {resolve,extname}=require('node:path')
const {createRequire}=require('node:module')
const assert=require('node:assert/strict')
const {chromium}=createRequire(resolve('apps/control/package.json'))('playwright-core')
async function main(){
 const root=resolve('apps/client/dist')
 const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;const file=resolve(root,'.'+(path==='/device'?'/login.html':path));if(!file.startsWith(root+require('node:path').sep))throw Error('path');const data=await readFile(file);res.writeHead(200,{'content-type':{'.html':'text/html','.js':'text/javascript','.css':'text/css'}[extname(file)]||'application/octet-stream'});res.end(data)}catch{res.writeHead(404);res.end()}})
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;let browser
 try{browser=await chromium.launch({channel:'chrome',headless:true});for(const width of [390,1280]){const page=await browser.newPage({viewport:{width,height:844}});let enabled=false,approved=0,preview=0,revoked=0,hostedAccount=false
 await page.route('**/api/**',route=>{const req=route.request(),p=new URL(req.url()).pathname;let data={};if(p==='/api/account')data=hostedAccount?{authenticated:true,ownerMarker:'a'.repeat(64)}:{authenticated:true,email:'owner@example.invalid'};else if(p==='/api/capabilities')data={hosted:{enabled}};else if(p==='/api/pairing')data={pairs:[]};else if(p==='/api/devices')data={bindings:[{deviceId:'d',id:'b',provider:'claude',displayName:'agent',sessionId:'session',generation:'1',grant:'read'}]};else if(p==='/api/devices/preview'){preview++;data={id:'d',bindings:[{provider:'claude',displayName:'agent',sessionId:'session',generation:'1'}],expiresAt:'2030-01-01T00:00:00Z'}}else if(p.endsWith('/approve')){approved++;assert.equal(req.postDataJSON().grant,'read')}else if(p.endsWith('/revoke'))revoked++;return route.fulfill({json:data})})
 await page.goto(origin+'/device?code=abcdef');await page.getByText('owner@example.invalid').waitFor();assert.equal(await page.getByRole('heading',{name:'Connect agents'}).count(),0)
 enabled=true;hostedAccount=true;await page.goto(origin+'/device?code=abcdef');await page.getByRole('heading',{name:'Connect agents'}).waitFor();assert.equal(await page.getByRole('link',{name:'Continue to Fleet'}).count(),0);assert.equal(await page.getByRole('heading',{name:'Paired agents'}).count(),0);assert.equal(await page.locator('#device-code').inputValue(),'abcdef');assert.equal(new URL(page.url()).search,'');assert.equal(preview,0);assert.equal(approved,0)
 await page.getByRole('button',{name:'Review',exact:true}).first().click();await page.getByRole('heading',{name:'Review requested sessions'}).waitFor();assert.equal(preview,1);assert.equal(approved,0);await page.getByRole('button',{name:'Grant access'}).click();await page.getByText('Access granted.').waitFor();assert.equal(approved,1);await page.getByRole('button',{name:'Revoke',exact:true}).first().click();await page.getByText('Session access revoked.').waitFor();assert.equal(revoked,1);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.close()}
 console.log('PASS: gated owner review, explicit approval, revoke and mobile layout')
 }finally{await browser?.close();await new Promise(r=>server.close(r))}}
main().catch(e=>{console.error(e);process.exitCode=1})

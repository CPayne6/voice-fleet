'use strict';
const {createRequire}=require('node:module');
const {resolve}=require('node:path');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const app=createRequire(resolve('apps/control/package.json'));
const {chromium}=app('playwright-core'),{PGlite}=app('@electric-sql/pglite'),express=app('express');
const {migrate}=app('./dist/database');
const {HostedDevices}=app('./dist/hosted-devices');
const {HostedLaunchers}=app('./dist/hosted-launchers');
const {HostedBrokers}=app('./dist/hosted-broker');
const {createHostedHttp}=app('./dist/hosted-http');
async function main(){
  const db=new PGlite(),origin='https://owner.invalid',owner={issuer:'https://issuer.invalid',subject:'alice'};
  let browser,server;
  try{
    await migrate(sql=>db.exec(sql));
    const scopes=new HostedLaunchers(db,{launchers:[{...owner,project:'atlas',provider:'claude',
      proofHash:randomBytes(32).toString('hex'),workspaceHash:randomBytes(32).toString('hex')}]},owner.issuer);
    const devices=new HostedDevices(db,origin,scopes),proof=randomBytes(32).toString('base64url');
    const start=await devices.start({proof,bindings:[{provider:'codex',displayName:'lead',sessionId:'chat',generation:'v1'}]});
    await devices.preview(owner,start.code);
    await devices.approve(owner,start.id,'followup');
    const {bindings:[{id,sessionId,generation}]}=await devices.claim(start.id,proof);
    await devices.setManager(owner,null,[{id,deviceId:start.id,sessionId,generation}]);
    const apps=createHostedHttp(devices,async()=>owner,origin,new HostedBrokers(devices),undefined,undefined,undefined,{deviceOrigin:'https://device.invalid'});
    apps.owner.get('/',(_,res)=>res.sendFile(resolve('apps/client/dist/login.html')));
    apps.owner.use(express.static(resolve('apps/client/dist')));
    server=apps.owner.listen(0,'127.0.0.1');
    await once(server,'listening');
    browser=await chromium.launch({channel:'chrome',headless:true});
    for(const width of [390,1280]){
      const page=await browser.newPage({viewport:{width,height:840}});
      page.setDefaultTimeout(8000);
      await page.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin!==origin||url.pathname.startsWith('/socket.io'))return route.abort();
        const response=await route.fetch({url:'http://127.0.0.1:'+server.address().port+url.pathname+url.search,
          headers:{...req.headers(),'cf-access-jwt-assertion':'test',origin}});
        await route.fulfill({response});
      });
      await page.goto(origin);
      const sharing=page.getByRole('checkbox',{name:/Share answers with Fleet/});
      assert.equal(await sharing.isChecked(),false);
      if(width===1280)await sharing.check();
      await page.getByRole('button',{name:'Allow future agents'}).click();
      await page.getByText(width===1280?/Connected agents share answers/:/Connected agents share status/).waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.getByRole('button',{name:'Revoke launcher'}).click();
      await sharing.waitFor();
      assert.equal(await sharing.isChecked(),false);
      await page.close();
    }
    console.log('PASS: phone and desktop project approvals, explicit sharing, revocation, and layout');
  } finally {await browser?.close();server?.close();await db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

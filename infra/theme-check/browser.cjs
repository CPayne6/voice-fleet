'use strict';
// Local, static visual regression: every API response is a synthetic fixture.
const { createServer } = require('node:http');
const { readFile, mkdir } = require('node:fs/promises');
const { resolve, extname, join } = require('node:path');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');
const { chromium } = createRequire(resolve('apps/control/package.json'))('playwright-core');

async function main() {
  const root = resolve('apps/client/dist');
  const shots = resolve('artifacts/theme');
  await mkdir(shots, {recursive:true});
  const server = createServer(async (req,res) => {
    try {
      const name = new URL(req.url,'http://localhost').pathname;
      if (name.includes('..')) throw Error('Invalid path');
      const file = resolve(root,'.'+(name === '/' ? '/index.html' : name));
      if (!file.startsWith(root + require('node:path').sep)) throw Error('Invalid path');
      const bytes = await readFile(file);
      const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[extname(file)] || 'application/octet-stream';
      res.writeHead(200,{'content-type':mime}); res.end(bytes);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolveListen => server.listen(0,'127.0.0.1',resolveListen));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({channel:'chrome',headless:true});
    for (const [label,viewport] of [['phone',{width:390,height:844}],['desktop',{width:1280,height:900}]]) {
      const context = await browser.newContext({viewport});
      const page = await context.newPage();
      let authenticated = true;
      await page.route('**/api/**', route => {
        const pathname = new URL(route.request().url()).pathname;
        const fixture = pathname === '/api/account' ? (authenticated ? {authenticated:true,email:'owner@example.invalid'} : {authenticated:false})
          : pathname === '/api/worker' ? {mode:'disabled',runners:[]}
          : pathname === '/api/plugins' ? {plugins:[]} : [];
        return route.fulfill({json:fixture});
      });
      await page.route('**/socket.io/**', route => route.abort());
      await page.route(url => url.origin !== origin, route => route.abort());
      await page.goto(origin+'/login.html');
      await page.getByText('owner@example.invalid',{exact:true}).waitFor();
      await page.screenshot({path:join(shots,`login-auth-${label}.png`),fullPage:true});
      const login = await page.evaluate(() => {
        const body=getComputedStyle(document.body), brand=getComputedStyle(document.querySelector('.brand'));
        return {background:body.backgroundColor,color:body.color,font:body.fontFamily,brandColor:brand.color,brandFont:brand.fontFamily,brandSize:brand.fontSize,mark:getComputedStyle(document.querySelector('.brand-mark')).backgroundColor};
      });
      await page.keyboard.press('Tab');
      const loginButton = await page.getByRole('link',{name:'Continue to Fleet'}).evaluate(element => {
        const style=getComputedStyle(element), rect=element.getBoundingClientRect();
        return {radius:style.borderRadius, height:rect.height, background:style.backgroundColor, color:style.color};
      });
      assert.ok(parseFloat(loginButton.radius) > 0 && loginButton.height >= 38,'Login action must retain a rounded, usable button shape');
      const loginFocus=await page.evaluate(() => { const style=getComputedStyle(document.activeElement); return {width:parseFloat(style.outlineWidth),style:style.outlineStyle,color:style.outlineColor}; });
      assert.ok(loginFocus.width >= 2 && loginFocus.style !== 'none','Login keyboard focus must be visible');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true,'Login must not overflow');
      authenticated = false;
      await page.goto(origin+'/login.html');
      await page.getByText('No verified owner session is available.').waitFor();
      await page.screenshot({path:join(shots,`login-anon-${label}.png`),fullPage:true});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true,'Anonymous login must not overflow');
      authenticated = true;
      await page.goto(origin+'/');
      await page.getByRole('heading',{name:'Agents'}).waitFor();
      await page.getByRole('link',{name:'Account',exact:true}).waitFor();
      const dashboard = await page.evaluate(() => {
        const body=getComputedStyle(document.body), brand=getComputedStyle(document.querySelector('.brand'));
        return {background:body.backgroundColor,color:body.color,font:body.fontFamily,brandColor:brand.color,brandFont:brand.fontFamily,brandSize:brand.fontSize,mark:getComputedStyle(document.querySelector('.brand-mark')).backgroundColor};
      });
      assert.deepEqual(dashboard,login,'Login and dashboard must share computed theme and brand');
      await page.keyboard.press('Tab');
      const dashboardFocus=await page.evaluate(() => { const style=getComputedStyle(document.activeElement); return {width:parseFloat(style.outlineWidth),style:style.outlineStyle,color:style.outlineColor}; });
      assert.ok(dashboardFocus.width >= 2 && dashboardFocus.style !== 'none','Dashboard keyboard focus must be visible');
      assert.equal(dashboardFocus.color,loginFocus.color,'Focus color should be shared');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true,'Dashboard must not overflow');
      await page.getByRole('button',{name:'New task'}).click();
      const dashboardButton=await page.getByRole('button',{name:'Queue job'}).evaluate(element => {
        const style=getComputedStyle(element), rect=element.getBoundingClientRect();
        return {radius:style.borderRadius,height:rect.height,background:style.backgroundColor,color:style.color};
      });
      assert.equal(dashboardButton.radius,loginButton.radius,'Primary link and button radius should match');
      assert.ok(dashboardButton.height >= 38,'Dashboard primary button must retain usable height');
      assert.equal(dashboardButton.background,loginButton.background,'Primary link and button background should match');
      assert.equal(dashboardButton.color,loginButton.color,'Primary link and button text color should match');
      await page.screenshot({path:join(shots,`dashboard-${label}.png`),fullPage:true});
      const manager = {name:'lab', driver:'http-environment', projects:['atlas','web'], canProvision:true,
        revision:'catalog', version:'initial', grant:null};
      const requests = [];
      await page.route('**/api/capabilities',route=>route.fulfill({json:{hosted:{enabled:true,environments:true}}}));
      await page.route('**/api/devices',route=>route.fulfill({json:{bindings:[]}}));
      await page.route('**/api/environments**',route=>{
        const request=route.request();
        if(request.method()==='GET') return route.fulfill({json:{environments:[manager]}});
        const operation=new URL(request.url()).pathname.split('/').pop();
        const body=request.postDataJSON();
        requests.push({operation,body});
        if(operation==='provision') return route.fulfill({status:202,json:{accepted:true}});
        manager.grant=operation==='approve'?{projects:body.projects,canProvision:true}:null;
        manager.version=operation;
        return route.fulfill({status:204});
      });
      await page.goto(origin+'/login.html');
      const panel=page.getByRole('region',{name:'Session managers'});
      const allow=panel.getByRole('button',{name:'Allow session creation'});
      await allow.waitFor();
      assert.ok(await allow.isDisabled());
      await panel.getByRole('checkbox',{name:'atlas'}).check();
      await allow.click();
      await panel.getByRole('textbox',{name:'Session name'}).fill('build');
      assert.equal(await panel.locator('option').count(),1);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await panel.getByRole('button',{name:'Create session'}).click();
      const result=panel.getByRole('status');
      await result.waitFor();
      const instructions=await result.innerText();
      assert.match(instructions,/Creation requested for build/);
      assert.match(instructions,/trusted launcher.*Check Paired agents/);
      assert.match(instructions,/Otherwise open Fleet Connect in the new session to pair it/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await panel.screenshot({path:join(shots,`manager-${label}.png`)});
      await panel.getByRole('button',{name:'Revoke access'}).click();
      await allow.waitFor();
      assert.deepEqual(requests.map(r=>r.operation),['approve','provision','revoke']);
      assert.deepEqual(requests[0].body,{revision:'catalog',version:'initial',projects:['atlas'],canProvision:true});
      const {idempotencyKey,...creation}=requests[1].body;
      assert.match(idempotencyKey,/^[a-f0-9-]{36}$/);
      assert.deepEqual(creation,{revision:'catalog',version:'approve',project:'atlas',name:'build'});
      assert.deepEqual(requests[2].body,{revision:'catalog',version:'approve'});
      // AoE creates an empty session. Never imply that the launcher can attach to that chat.
      manager.driver='aoe-environment';
      await page.reload();
      await panel.getByText(/Agent of Empires/).waitFor();
      await panel.getByRole('checkbox',{name:'atlas'}).check();
      await allow.click();
      await panel.getByRole('textbox',{name:'Session name'}).fill('docs');
      await panel.getByRole('button',{name:'Create session'}).click();
      await result.waitFor();
      assert.equal(await result.innerText(),'Creation requested for docs. Open Fleet Connect in the new session to pair it.');
      await context.close();
    }
    console.log('PASS: shared theme, keyboard focus, and phone/desktop overflow with local fixtures');
  } finally { await browser?.close(); await new Promise(resolveClose => server.close(resolveClose)); }
}
main().catch(error => { console.error(error); process.exitCode=1; });

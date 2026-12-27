'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { requestSetup } = require('./plugin-setup.cjs');

test('explicit review and confirmation return the canonical local project', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-setup-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  let base;
  const setup = requestSetup({ serviceOrigin:null, provider:'codex', openBrowser: async url => {
    base = new URL(url);
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(await page.text(), /Fleet sign-in isn.t configured/i);
    const body = new URLSearchParams({ deviceOrigin:'https://device.invalid', ownerOrigin:'https://owner.invalid', workspace:dir, alias:'atlas', action:'confirm' });
    const send = (data, extra = {}) => fetch(url, {method:'POST', headers:{origin:base.origin,'content-type':'application/x-www-form-urlencoded',...extra},body:data});
    assert.equal((await send(body)).status, 400, 'confirmation requires a review');
    body.set('action', 'review');
    assert.equal((await send(body, {origin:'https://evil.invalid'})).status, 403);
    const review = await send(body);
    assert.equal(review.status, 200);
    assert.match(await review.text(), /Share bounded answers: <strong>Off/);
    const invalidReview = new URLSearchParams(body); invalidReview.set('alias', 'bad--alias');
    assert.equal((await send(invalidReview)).status, 400);
    body.set('action', 'confirm');
    assert.equal((await send(body)).status, 400, 'invalid new review invalidates previous review');
    body.set('action', 'review'); assert.equal((await send(body)).status, 200);
    body.set('action', 'confirm');
    const changed = new URLSearchParams(body); changed.set('alias','other');
    assert.equal((await send(changed)).status, 400);
    assert.equal((await send(body)).status, 200);
  }});
  assert.deepEqual(await setup, { provider:'codex', deviceOrigin:'https://device.invalid', ownerOrigin:'https://owner.invalid', workspace:fs.realpathSync(dir), alias:'atlas', shareAnswers:false });
  await assert.rejects(fetch(base));
});

test('malformed input and untrusted host cannot create a session', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-setup-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const abort = new AbortController();
  const setup = requestSetup({ serviceOrigin:null, provider:'claude', signal:abort.signal, openBrowser: async url => {
    const root = new URL(url);
    const body = new URLSearchParams({deviceOrigin:'https://same.invalid',ownerOrigin:'https://SAME.invalid/',workspace:dir,alias:'bad alias',action:'review'});
    const bad = await fetch(url,{method:'POST',headers:{origin:root.origin,'content-type':'application/x-www-form-urlencoded'},body});
    assert.equal(bad.status,400);
    const duplicate = new URLSearchParams({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid',workspace:dir,alias:'atlas',action:'review'});
    duplicate.append('alias','other');
    assert.equal((await fetch(url,{method:'POST',headers:{origin:root.origin,'content-type':'application/x-www-form-urlencoded'},body:duplicate})).status,400);
    for (const alias of ['atlas-', 'atlas--beta']) { const invalid = new URLSearchParams({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid',workspace:dir,alias,action:'review'}); assert.equal((await fetch(url,{method:'POST',headers:{origin:root.origin,'content-type':'application/x-www-form-urlencoded'},body:invalid})).status,400); }
    const status = await new Promise((resolve,reject) => { const req=require('node:http').get({hostname:'127.0.0.1',port:root.port,path:root.pathname,headers:{host:'localhost:'+root.port}},r=>{r.resume();resolve(r.statusCode)});req.on('error',reject); });
    assert.equal(status,403);
    abort.abort();
  }});
  await assert.rejects(setup, /cancelled/);
});

test('cancelled and invalid setup requests never launch a browser', async () => {
  const abort = new AbortController(); abort.abort();
  let opened = false;
  await assert.rejects(requestSetup({ serviceOrigin:null,provider:'claude',signal:abort.signal,openBrowser:()=>{opened=true;}}), /cancelled/);
  await assert.rejects(requestSetup({ serviceOrigin:null,provider:'other',openBrowser:()=>{opened=true;}}), /Invalid/);
  assert.equal(opened,false);
});

test('discovers only the requested device origin and freezes it for confirmation', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-discovery-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let calls=0;
  const setup=requestSetup({ serviceOrigin:null,provider:'claude',fetcher:async (url,options)=>{
    calls++;assert.equal(url.href,'https://device.invalid/.well-known/voice-fleet');
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
    assert.equal(options.headers.authorization,undefined);
    return Response.json({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid'});
  },openBrowser:async url=>{
    const root=new URL(url), headers={origin:root.origin,'content-type':'application/x-www-form-urlencoded'};
    const body=new URLSearchParams({deviceOrigin:'https://device.invalid',ownerOrigin:'',workspace:dir,alias:'atlas',action:'review'});
    const review=await fetch(url,{method:'POST',headers,body});assert.equal(review.status,200);
    const html=await review.text();assert.match(html,/https:\/\/owner\.invalid/);
    body.set('ownerOrigin','https://owner.invalid');body.set('action','confirm');
    const confirmation=await fetch(url,{method:'POST',headers,body});assert.equal(confirmation.status,200);
    assert.match(await confirmation.text(),/Settings confirmed/);
  }});
  assert.equal((await setup).ownerOrigin,'https://owner.invalid');assert.equal(calls,1);
});

test('invalid discovery fails closed and manual owner remains available', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-discovery-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const setup=requestSetup({ serviceOrigin:null,provider:'codex',fetcher:async()=>Response.json({deviceOrigin:'https://other.invalid',ownerOrigin:'https://owner.invalid'}),openBrowser:async url=>{
    const root=new URL(url),headers={origin:root.origin,'content-type':'application/x-www-form-urlencoded'};
    const body=new URLSearchParams({deviceOrigin:'https://device.invalid',ownerOrigin:'',workspace:dir,alias:'atlas',action:'review'});
    const failed=await fetch(url,{method:'POST',headers,body});assert.equal(failed.status,400);
    assert.match(await failed.text(),/Check your Fleet address and project in Advanced settings/);
    body.set('ownerOrigin','https://owner.invalid');assert.equal((await fetch(url,{method:'POST',headers,body})).status,200);
    body.set('action','confirm');assert.equal((await fetch(url,{method:'POST',headers,body})).status,200);
  }});
  assert.equal((await setup).deviceOrigin,'https://device.invalid');
});

test('redirects, invalid origin metadata and oversized discovery never become a review', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-discovery-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const abort=new AbortController(), replies=[
    Response.redirect('https://other.invalid/',302),
    Response.json({deviceOrigin:'https://device.invalid',ownerOrigin:'http://owner.invalid'}),
    Response.json({deviceOrigin:'https://device.invalid',ownerOrigin:'https://device.invalid'}),
    new Response('x'.repeat(5000),{headers:{'content-type':'application/json'}}),
  ];
  const setup=requestSetup({ serviceOrigin:null,provider:'codex',signal:abort.signal,fetcher:async()=>replies.shift(),openBrowser:async url=>{
    const root=new URL(url),headers={origin:root.origin,'content-type':'application/x-www-form-urlencoded'};
    for(let i=0;i<4;i++){
      const body=new URLSearchParams({deviceOrigin:'https://device.invalid',ownerOrigin:'',workspace:dir,alias:'atlas',action:'review'});
      const response=await fetch(url,{method:'POST',headers,body});assert.equal(response.status,400);
      assert.doesNotMatch(await response.text(),/Review connection/);
    }
    abort.abort();
  }});
  await assert.rejects(setup,/cancelled/);
});

test('Chrome completes the reviewed local setup form', {skip:process.env.FLEET_SETUP_BROWSER_CHECK!=='1'}, async t => {
  const {chromium}=require(require.resolve('playwright-core',{paths:[path.resolve(__dirname,'../../apps/control')]}));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-form-'));
  const browser=await chromium.launch({channel:'chrome',headless:true});
  t.after(async()=>{await browser.close();fs.rmSync(dir,{recursive:true,force:true});});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const setup=requestSetup({ serviceOrigin:null,provider:'codex',fetcher:async()=>Response.json({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid'}),openBrowser:async url=>{
    await page.goto(url);
    await page.getByText('Use your own Fleet server').click();
    await page.getByText('Connection settings',{exact:true}).click();
    await page.getByLabel('Fleet server').fill('https://device.invalid');
    await page.getByLabel('Absolute local project directory').fill(dir);
    await page.getByLabel('Chat name').fill('atlas');
    await page.getByRole('button',{name:'Continue with your server'}).click();
    await page.getByRole('heading',{name:'Review connection'}).waitFor();
    assert.equal(await page.getByText('https://owner.invalid',{exact:true}).count(),1);
    assert.equal(await page.getByText(fs.realpathSync(dir),{exact:true}).count(),1);
    await page.getByRole('button',{name:'Sign in with Fleet'}).click();
  }});
  const result=await setup;assert.equal(result.alias,'atlas');assert.equal(result.shareAnswers,false);
});

test('existing-chat consent pins the host project and explains inherited permissions', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-existing-setup-')),other=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-other-setup-'));
  t.after(()=>{fs.rmSync(dir,{recursive:true,force:true});fs.rmSync(other,{recursive:true,force:true});});
  const setup=requestSetup({ serviceOrigin:null,provider:'claude',mode:'existing',workspace:dir,openBrowser:async url=>{
    const root=new URL(url),headers={origin:root.origin,'content-type':'application/x-www-form-urlencoded'};
    const html=await (await fetch(url)).text();assert.match(html,/links the current chat/i);assert.match(html,/normal tool permissions/i);assert.match(html,/cannot approve permissions/i);assert.match(html,/only while this chat is waiting/i);assert.match(html,/readonly/);assert.doesNotMatch(html,/This creates a new Fleet-managed session/i);
    const form=new URLSearchParams({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid',workspace:other,alias:'atlas',action:'review'});
    assert.equal((await fetch(url,{method:'POST',headers,body:form})).status,400);
    form.set('workspace',dir);const review=await fetch(url,{method:'POST',headers,body:form});assert.equal(review.status,200);const reviewHtml=await review.text();assert.match(reviewHtml,/this chat/i);assert.match(reviewHtml,/Share bounded answers: <strong>Off/);
    form.set('action','confirm');assert.equal((await fetch(url,{method:'POST',headers,body:form})).status,200);
  }});
  const result=await setup;assert.equal(result.workspace,fs.realpathSync(dir));assert.equal(result.shareAnswers,false);
});

test('Chrome reviews current-chat permissions and fixed project', {skip:process.env.FLEET_SETUP_BROWSER_CHECK!=='1'}, async t => {
  const {chromium}=require(require.resolve('playwright-core',{paths:[path.resolve(__dirname,'../../apps/control')]}));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-existing-form-')),browser=await chromium.launch({channel:'chrome',headless:true});
  t.after(async()=>{await browser.close();fs.rmSync(dir,{recursive:true,force:true});});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const setup=requestSetup({ serviceOrigin:null,provider:'codex',mode:'existing',workspace:dir,fetcher:async()=>Response.json({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid'}),openBrowser:async url=>{
    await page.goto(url);await page.getByText('Use your own Fleet server').click();await page.getByText('Connection settings',{exact:true}).click();
    assert.equal(await page.getByLabel('Plugin working directory').getAttribute('readonly'),'');assert.match(await page.locator('main').innerText(),/normal tool permissions/i);
    await page.getByLabel('Fleet server').fill('https://device.invalid');await page.getByLabel('Chat name').fill('atlas');await page.getByRole('button',{name:'Continue with your server'}).click();
    await page.getByRole('heading',{name:'Review connection'}).waitFor();assert.match(await page.locator('main').innerText(),/this chat/i);await page.getByText('Connection details').click();assert.match(await page.locator('main').innerText(),/Share bounded answers: Off/i);await page.getByRole('button',{name:'Sign in with Fleet'}).click();
  }});
  assert.equal((await setup).workspace,fs.realpathSync(dir));
});

test('configured origin is fixed, private and requires explicit reviewed approval',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-signin-config-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let calls=0;
 const setup=requestSetup({provider:'codex',mode:'existing',workspace:dir,serviceOrigin:'https://device.invalid',defaultAlias:'chat-123abc',fetcher:async(url,options)=>{calls++;assert.equal(url.href,'https://device.invalid/.well-known/voice-fleet');assert.equal(options.credentials,'omit');assert.equal(options.headers.authorization,undefined);return Response.json({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid'});},openBrowser:async url=>{
   const base=new URL(url),headers={origin:base.origin,'content-type':'application/x-www-form-urlencoded'},page=await(await fetch(url)).text();assert.match(page,/Continue to Fleet/);assert.match(page,/chat-123abc/);assert.doesNotMatch(page,/type="password"|client.?secret|bearer/i);
   const form=new URLSearchParams({deviceOrigin:'https://evil.invalid',ownerOrigin:'',workspace:dir,alias:'chat-123abc',action:'review'}),send=()=>fetch(url,{method:'POST',headers,body:form});assert.equal((await send()).status,400);assert.equal(calls,0);
   form.set('deviceOrigin','https://device.invalid');form.set('ownerOrigin','https://evil.invalid');assert.equal((await send()).status,400);assert.equal(calls,0);
   form.set('ownerOrigin','');const review=await send();assert.equal(review.status,200);assert.match(await review.text(),/Review connection/);assert.equal(calls,1);
   form.set('ownerOrigin','https://owner.invalid');form.set('action','confirm');const changed=new URLSearchParams(form);changed.set('alias','other');assert.equal((await fetch(url,{method:'POST',headers,body:changed})).status,400);assert.equal((await send()).status,200);
 }});const result=await setup;assert.equal(result.alias,'chat-123abc');assert.equal(result.shareAnswers,false);assert.equal(result.ownerOrigin,'https://owner.invalid');
});

test('configured sign-in works on phone and desktop without credential fields', {skip:process.env.FLEET_SETUP_BROWSER_CHECK!=='1'}, async t=>{
 const {chromium}=require(require.resolve('playwright-core',{paths:[path.resolve(__dirname,'../../apps/control')]}));const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-responsive-')),browser=await chromium.launch({channel:'chrome',headless:true});t.after(async()=>{await browser.close();fs.rmSync(dir,{recursive:true,force:true});});
 const out=process.env.FLEET_SIGNIN_SCREENSHOTS;if(out)fs.mkdirSync(out,{recursive:true});
 for(const [name,width,height] of [['phone',390,844],['desktop',1440,900]]){
  const page=await browser.newPage({viewport:{width,height}});
  const setup=requestSetup({provider:'codex',mode:'existing',workspace:dir,serviceOrigin:'https://device.invalid',defaultAlias:'chat-123abc',fetcher:async()=>Response.json({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid'}),openBrowser:async url=>{
   await page.goto(url);assert.equal(await page.getByRole('heading',{name:'Sign in to Fleet'}).count(),1);assert.equal(await page.getByRole('button',{name:'Continue to Fleet'}).isEnabled(),true);assert.equal(await page.locator('input[type=password]').count(),0);assert.equal(await page.getByLabel('Fleet server').count(),0);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);if(out)await page.screenshot({path:path.join(out,name+'-signin.png'),fullPage:true});
   await page.getByText('Connection settings',{exact:true}).click();assert.equal(await page.getByLabel('Chat name').inputValue(),'chat-123abc');assert.equal(await page.getByLabel('Share bounded provider answers with Fleet').isChecked(),false);await page.getByText('Connection settings',{exact:true}).click();
   await page.getByRole('button',{name:'Continue to Fleet'}).click();await page.getByRole('heading',{name:'Review connection'}).waitFor();assert.match(await page.locator('main').innerText(),/this chat keeps its normal tool permissions/i);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);if(out)await page.screenshot({path:path.join(out,name+'-review.png'),fullPage:true});await page.getByRole('button',{name:'Sign in with Fleet'}).click();
  }});const result=await setup;assert.equal(result.alias,'chat-123abc');assert.equal(result.shareAnswers,false);await page.close();
 }
});

test('unconfigured setup offers explicit self-hosted fallback', {skip:process.env.FLEET_SETUP_BROWSER_CHECK!=='1'}, async t=>{
 const {chromium}=require(require.resolve('playwright-core',{paths:[path.resolve(__dirname,'../../apps/control')]}));const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-unconfigured-')),browser=await chromium.launch({channel:'chrome',headless:true}),abort=new AbortController();t.after(async()=>{await browser.close();fs.rmSync(dir,{recursive:true,force:true});});const page=await browser.newPage({viewport:{width:390,height:844}});
 const setup=requestSetup({provider:'claude',mode:'existing',workspace:dir,serviceOrigin:null,defaultAlias:'chat-xyz',signal:abort.signal,openBrowser:async url=>{await page.goto(url);assert.match(await page.locator('main').innerText(),/isn.t configured/i);assert.equal(await page.getByRole('button',{name:'Continue to Fleet'}).isDisabled(),true);assert.equal(await page.getByLabel('Fleet server').isVisible(),false);if(process.env.FLEET_SIGNIN_SCREENSHOTS)await page.screenshot({path:path.join(process.env.FLEET_SIGNIN_SCREENSHOTS,'phone-unconfigured.png'),fullPage:true});await page.getByText('Use your own Fleet server').click();assert.equal(await page.getByLabel('Fleet server').isVisible(),true);assert.equal(await page.getByRole('button',{name:'Continue with your server'}).isEnabled(),true);abort.abort();}});
 await assert.rejects(setup,/cancelled/);
});

test('a configured existing chat opens only the approval page in Chrome without a referrer', {
  skip: process.env.FLEET_SETUP_BROWSER_CHECK !== '1',
  timeout: 30000,
}, async t => {
  const { chromium } = require(require.resolve('playwright-core', {
    paths: [path.resolve(__dirname, '../../apps/control')],
  }));
  const { createServer } = require('./plugin-server.cjs');
  const { createRuntime } = require('./plugin-runtime.cjs');
  const { randomUUID } = require('node:crypto');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-one-tab-'));
  const deviceOrigin = 'https://device.invalid';
  const ownerOrigin = 'https://owner.invalid';
  const id = randomUUID(), code = 'synthetic-approval';
  const verificationUri = ownerOrigin + '/device?code=' + code;
  let descriptor, approved = false, linked = false, launches = 0;
  const { promise: opened, resolve: onOpen } = Promise.withResolvers();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width:390, height:844 } });
  const pages = [], approvals = [];
  context.on('page', p => pages.push(p));
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const runtime = createRuntime({
    stateDirectory: dir,
    openBrowser: () => { launches++; throw Error('Unexpected second browser launch'); },
    request: async (route, payload) => {
      if (route === '/api/devices/start') {
        [descriptor] = payload.bindings;
        return { id, code, verificationUri, expiresAt: new Date(Date.now()+60000).toISOString(), intervalSeconds: 1 };
      }
      if (route === '/api/devices/' + id + '/poll') return { status: approved ? 'approved' : 'pending' };
      assert.equal(route, '/api/devices/' + id + '/claim');
      assert.equal(approved, true);
      return { id, bindings: [{ ...descriptor, id: randomUUID(), grant: 'read' }] };
    },
    send: async () => { linked = true; return {}; },
  });
  const plugin = createServer({
    provider: 'codex', runtime,
    identify: () => ({ localIdentity: 'disposable-thread', workspace: dir }),
    requestSetup: options => requestSetup({
      ...options, serviceOrigin: deviceOrigin, fetcher: async () => Response.json({deviceOrigin, ownerOrigin}),
    }),
    browser: (url, kind) => { launches++; onOpen({url,kind}); },
  });
  t.after(async () => {
    await plugin.close();
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal((await plugin.call('link_this_chat', {})).state, 'pending');
  const {url,kind} = await opened;
  assert.equal(kind, 'owner');
  assert.equal(url, verificationUri);
  assert.equal(descriptor.displayName.startsWith('chat-'), true);
  assert.deepEqual(Object.keys(descriptor).sort(), ['displayName','generation','provider','sessionId']);
  await context.route('**/*', async route => {
    const req = route.request();
    if (req.url() !== verificationUri) return route.abort();
    approvals.push({ method: req.method(), headers: await req.allHeaders(), body: req.postData() });
    return route.fulfill({ contentType: 'text/html', body: '<h1>Review device access</h1><button>Approve fixture</button>' });
  });
  await page.goto(url);
  await page.getByRole('heading', { name: 'Review device access' }).waitFor();
  assert.equal(page.url(), verificationUri);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].method, 'GET');
  assert.equal(approvals[0].headers.referer, undefined);
  assert.equal(approvals[0].body, null);
  assert.equal(await page.evaluate(() => document.referrer), '');
  assert.equal((await plugin.call('status', {})).state, 'pending');
  await page.getByRole('button', { name: 'Approve fixture' }).click();
  approved = true;
  for (let i = 0; i < 100 && !linked; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(linked, true);
  assert.equal(launches, 1);
  assert.equal(pages.length, 1);
  assert.equal(pages[0], page);
});

test('same-tab handoff rejects destinations outside the reviewed owner and exact device route', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-handoff-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  for (const target of [
    'https://evil.invalid/device?code=1234',
    'https://owner.invalid:444/device?code=1234',
    'https://owner.invalid/device?code=first&code=second',
    'https://owner.invalid/device?code=1234&next=https://evil.invalid',
    'https://owner.invalid/device?code=1234#fragment',
    'https://user@owner.invalid/device?code=1234',
    'https://owner.invalid/other?code=1234',
    'http://owner.invalid/device?code=1234',
  ]) {
    const { promise: opened, resolve: onOpen } = Promise.withResolvers();
    const pending = requestSetup({
      serviceOrigin:null, provider:'codex', sameTab:true, openBrowser:onOpen,
    });
    const url = await opened;
    const body = new URLSearchParams({
      deviceOrigin:'https://device.invalid', ownerOrigin:'https://owner.invalid',
      workspace:dir, alias:'atlas', action:'review',
    });
    const send = () => fetch(url, {
      method:'POST', headers:{ origin:new URL(url).origin }, body, redirect:'error',
    });
    assert.equal((await send()).status, 200);
    body.set('action', 'confirm');
    const response = send();
    const { approvalPage } = await pending;
    assert.throws(() => approvalPage.open(target), /Invalid approval destination/);
    const failure = await response;
    assert.equal(failure.status, 502);
    assert.equal(failure.headers.get('location'), null);
    assert.doesNotMatch(await failure.text(), /http-equiv="refresh"|evil\.invalid|code=1234/);
  }
});

test('configured current-chat linking needs only a verified owner grant and refuses bad discovery', async () => {
  const deviceOrigin = 'https://device.invalid', ownerOrigin = 'https://owner.invalid';
  const approvals = [];
  const options = {
    provider: 'claude', mode: 'existing', workspace: __dirname,
    sameTab: true, defaultAlias: 'chat-123', serviceOrigin: deviceOrigin,
    openBrowser: (url, kind) => approvals.push({url, kind}),
    fetcher: async () => Response.json({deviceOrigin, ownerOrigin}),
  };
  await assert.rejects(requestSetup({...options, fetcher: async () =>
    Response.json({deviceOrigin: 'https://different.invalid', ownerOrigin})}), /Discovery unavailable/);
  const controller = new AbortController();
  const cancelled = await requestSetup({...options, signal:controller.signal});
  controller.abort();
  assert.throws(() => cancelled.openApproval(ownerOrigin+'/device?code=abcd'), /unavailable/);
  const setup = await requestSetup(options);
  assert.equal(setup.workspace, fs.realpathSync(__dirname));
  assert.equal(setup.alias, 'chat-123');
  assert.equal(setup.shareAnswers, false);
  for (const url of [
    'https://elsewhere.invalid/device?code=abcd',
    'https://owner.invalid/device?code=abcd&extra=1',
    'https://owner.invalid/device?code=abcd#fragment',
    'https://owner.invalid/other?code=abcd',
    'https://user@owner.invalid/device?code=abcd',
  ]) assert.throws(() => setup.openApproval(url), /Invalid approval destination/);
  assert.equal(approvals.length, 0);
  const url = ownerOrigin + '/device?code=abcd';
  await setup.openApproval(url);
  assert.throws(() => setup.openApproval(url), /unavailable/);
  assert.deepEqual(approvals, [{url, kind:'owner'}]);
});

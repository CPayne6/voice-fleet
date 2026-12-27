'use strict';

// Run explicitly with node --test infra/dev-signin/direct-browser.test.cjs after building apps/control.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const test = require('node:test');
const {randomBytes,randomUUID}=require('node:crypto');

if (process.argv[2] === '--browser') {
  check(process.argv[3]).catch(err => { console.error(err.message); process.exitCode = 1; });
} else for (const manager of [false,true]) test(manager?'manager setup stays in one tab and receives two replies':'configured current chat opens the local grant directly, once', {timeout: 90000}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-direct-'));
  const env = {...process.env, TEMP: dir, TMP: dir, TMPDIR: dir};
  delete env.NODE_TEST_CONTEXT;
  delete env.FLEET_REVIEW_SHARING;
  const server = spawn(process.execPath, [path.join(__dirname,'start.cjs'),...(manager?['--manager']:[])], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  let child;
  t.after(async () => {
    for (const proc of [child, server]) if (proc && proc.exitCode === null && !proc.signalCode) {
      const closed = once(proc, 'close');
      proc.kill();
      await closed;
    }
    fs.rmSync(dir, {recursive:true,force:true,maxRetries:20,retryDelay:100});
  });
  const stream = createInterface({input:server.stdout});
  let catalog;
  for await (const line of stream) {
    if (line.startsWith('Temporary catalog: ')) {
      catalog = line.slice('Temporary catalog: '.length);
      break;
    }
  }
  assert.ok(catalog && path.relative(dir,catalog).split(path.sep)[0].startsWith('fleet-local-dev-'));
  const plugin = path.join(catalog,'packages','fleet-connect');
  const settings = require(path.join(plugin,'mcp.json')).mcpServers['fleet-connect'].env;
  assert.equal(new URL(settings.FLEET_DEVICE_ORIGIN).hostname, '127.0.0.1');
  // Node loads the per-run CA at process startup. No system trust changes.
  child = spawn(process.execPath, [__filename, '--browser', plugin], {
    env:{...env, ...settings}, stdio:'inherit', windowsHide:true,
  });
  assert.equal((await once(child,'close'))[0],0);
});

async function check(plugin) {
  const {chromium} = require(require.resolve('playwright-core',{paths:[path.resolve(__dirname,'../../apps/control')]}));
  const {createRuntime} = require(path.join(plugin,'plugin-runtime.cjs'));
  const {requestSetup} = require(path.join(plugin,'plugin-setup.cjs'));
  const {createServer} = require(path.join(plugin,'plugin-server.cjs'));
  const {spki,chrome} = require(path.join(plugin,'dev-browser.json'));
  const browser = await chromium.launch({executablePath:chrome,headless:true,args:['--ignore-certificate-errors-spki-list='+spki]});
  let server;
  try {
    const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,reducedMotion:'reduce'});
    const manager=process.env.FLEET_REVIEW_SHARING==='1';
    const pages=[], launches=[], docs=[], posts=[], errors=[];
    let setupOrigin;
    context.on('page',p=>pages.push(p));
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror',error=>errors.push(error.name));
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text().split(':')[0].slice(0,40))});
    await context.route('**/*',route=>{
      const request=route.request(), url=new URL(request.url());
      if(url.hostname!=='127.0.0.1')return route.abort();
      if(url.origin===setupOrigin)return route.continue();
      if(url.protocol!=='https:')return route.abort();
      if(request.isNavigationRequest())docs.push(url.pathname);
      if(request.method()==='POST')posts.push(url.pathname);
      return route.continue();
    });
    const runtime=createRuntime({stateDirectory:path.join(os.tmpdir(),'isolated-state'),pollIntervalMs:100});
    server=createServer({
      provider:'codex',runtime,requestSetup,
      identify:()=>({localIdentity:'disposable-host-thread',workspace:plugin}),
      browser:async (url,kind='setup')=>{
        launches.push(kind);
        if(manager){
          assert.equal(kind,'setup');
          setupOrigin=new URL(url).origin;
          assert.match(setupOrigin,/^http:\/\/127\.0\.0\.1:\d+$/);
          await page.goto(url);
          return;
        }
        assert.equal(kind,'owner');
        assert.equal(new URL(url).pathname,'/device');
        await page.goto(url);
      },
    });
    const link=server.call('link_this_chat',{});
    if(manager){
      await page.getByText('Connection settings').click();
      await page.locator('#alias').fill('lead');
      const share=page.locator('input[name=shareAnswers]');
      assert.equal(await share.isChecked(),false);
      await share.check();
      await page.getByRole('button',{name:'Continue to Fleet'}).click();
      await page.getByRole('button',{name:'Sign in with Fleet'}).click();
    }
    assert.equal((await link).state,'pending');
    await page.locator('#approve').waitFor({state:'visible'});
    assert.equal(await page.locator('#signin,#welcome').count(),0);
    assert.equal(await page.locator('#review').isVisible(),true);
    assert.match(await page.locator('#sessions').innerText(),/codex/i);
    assert.equal(await page.locator('input[value=read]').isChecked(),true);
    assert.deepEqual(posts,['/dev/preview']);
    assert.equal((await server.call('status',{})).state,'pending');
    for(const [width,height] of screens) {
      await page.setViewportSize({width,height});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    }
    await page.setViewportSize({width:390,height:844});
    if(manager)await page.locator('input[value=followup]').check();
    if(!manager&&process.env.FLEET_DIRECT_SCREENSHOT)await page.screenshot({path:process.env.FLEET_DIRECT_SCREENSHOT,fullPage:true});
    await page.locator('#approve').click();
    await page.locator('#complete').waitFor({state:'visible'});
    assert.deepEqual(posts,['/dev/preview','/dev/approve']);
    assert.deepEqual(docs,['/device']);
    assert.deepEqual(launches,[manager?'setup':'owner']);
    assert.equal(pages.length,1);
    assert.equal(pages[0],page);
    for(let i=0;i<100;i++){
      if(['linked','online'].includes((await server.call('status',{})).state)){
        if(manager)await checkManager(page,server,errors,posts);
        assert.equal(pages.length,1);
        return;
      }
      await new Promise(r=>setTimeout(r,150));
    }
    assert.fail('The plugin did not claim the approved grant.');
  } finally {
    await server?.close();
    await browser.close();
  }
}

// Two distinct disposable devices use the same public name. Neither has access to a real provider.
async function addPeer(owner) {
  const device=process.env.FLEET_DEVICE_ORIGIN;
  const proof=randomBytes(32).toString('base64url');
  const scope={sessionId:randomUUID(),generation:randomUUID()};
  async function post(origin,route,body,credential=false){
    assert.equal(new URL(origin).hostname,'127.0.0.1');
    const response=await fetch(origin+route,{method:'POST',redirect:'error',body:JSON.stringify(body),
      headers:{'content-type':'application/json',origin,...(credential?{authorization:'Bearer '+proof}:{})}});
    assert.ok(response.ok,route.split('/').at(-1)+' failed '+response.status);
    if(response.status!==204)return response.json();
  }
  const {id,code}=await post(device,'/api/devices/start',{proof,bindings:[{...scope,displayName:'atlas',provider:'claude'}]});
  await post(owner,'/dev/preview',{code});
  await post(owner,'/dev/approve',{id,code,grant:'followup'});
  const {bindings:[binding]}=await post(device,'/api/devices/'+id+'/claim',{},true);
  await post(device,'/api/devices/'+id+'/bindings/'+binding.id+'/poll-operations',scope,true);
}

const screens=[[320,640],[390,844],[412,915],[1200,850]];
async function geometry(page,width,height) {
  await page.setViewportSize({width,height});
  const problems=await page.evaluate(async()=>{
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const issues=[];
    if(document.documentElement.scrollWidth>innerWidth)issues.push('horizontal overflow');
    for(const element of document.querySelectorAll('main,[role="log"],article')) {
      if(element.scrollWidth>element.clientWidth+1)issues.push(element.tagName+' hidden overflow');
    }
    for(const el of document.querySelectorAll('button,textarea,summary,input[type=radio],input[type=checkbox]')){
      const target=el.closest('label')||el;
      const box=target.getBoundingClientRect();
      if(!box.width || !box.height)continue;
      const name=target.tagName+' '+(target.getAttribute('aria-label')||target.textContent.trim().slice(0,15));
      if(box.x<-.5 || box.right>innerWidth+.5)issues.push(name+' out of bounds');
      if(innerWidth<=412 && (box.width<48 || box.height<48))issues.push(name+' touch size '+box.width+'x'+box.height);
      if(target.scrollWidth>target.clientWidth+1)issues.push(name+' clipped');
    }
    if(document.querySelector('#turn')) {
      const composer=document.querySelector('#turn');
      if(parseFloat(getComputedStyle(composer).fontSize)<16 && innerWidth<=412)issues.push('composer type too small');
      for(const el of [composer,...composer.form.querySelectorAll('button')]){
        const box=el.getBoundingClientRect();
        if(box.y<0 || box.bottom>innerHeight+.5 || !el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)))
          issues.push(el.tagName+' composer obscured');
      }
    }
    return issues;
  });
  assert.deepEqual(problems,[],width+'x'+height+' '+problems.join(', '));
  assert.doesNotMatch(await page.locator('body').innerText(),/\b[a-f\d]{8}\b|127\.0\.0\.1|[a-f\d]{16}/i);
}

async function capture(page,stage) {
  for(const [width,height] of screens) {
    await geometry(page,width,height);
    if(stage==='conversation')assert.ok(await page.getByRole('log').evaluate(el=>
      el.lastElementChild.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1),
      'Last reply hidden behind composer at '+width);
    if(process.env.FLEET_MANAGER_CAPTURES)
      await page.screenshot({path:path.join(process.env.FLEET_MANAGER_CAPTURES,stage+'-'+width+'.png'),animations:'disabled'});
  }
  await page.setViewportSize({width:390,height:844});
}

async function checkManager(page,server,errors,posts) {
  for(let i=0;i<2;i++)await addPeer(new URL(page.url()).origin);
  await page.getByRole('link',{name:'Open voice manager'}).tap();
  const primary=page.getByRole('radio',{name:/lead/i});
  const peers=page.getByRole('radio',{name:/atlas/i});
  const button=name=>page.getByRole('button',{name,exact:true});
  await primary.waitFor({state:'attached'});
  assert.equal(await peers.count(),2);
  for(const n of [1,2])assert.equal(await page.getByRole('radio',{name:new RegExp('atlas.*Session '+n,'i')}).count(),1);
  assert.equal(await button('Save voice manager').isDisabled(),true);
  await primary.locator('..').tap();
  assert.ok(await primary.isChecked());
  await page.getByRole('checkbox',{name:/atlas.*Session 2/i}).locator('..').tap();
  await capture(page,'choose');
  await button('Save voice manager').tap();
  const input=page.getByRole('textbox',{name:/Message lead/i});
  await input.waitFor({state:'visible'});
  const log=page.getByRole('log',{name:'Conversation'});
  await input.fill('Fleet, '+ 'a'.repeat(490));
  await geometry(page,320,350);
  await input.press('Shift+Enter');
  assert.match(await input.inputValue(),/\n$/);
  assert.equal(posts.filter(path=>path==='/dev/manager/turn').length,0);
  await input.fill('');
  assert.ok(await button('Send').isDisabled());
  await page.setViewportSize({width:390,height:844});
  const turns=[
    ['how did the login tests go','All 12 login tests passed. I also checked the reset link on a narrow screen.'],
    ['what should we check next','Try signing in with an expired link. The app should offer to send a new one.'],
  ];
  for(const [index,[text,answer]] of turns.entries()){
    const listening=server.call('wait_for_phone',index?{continueListening:true}:{listenMinutes:1});
    await input.tap();
    await input.fill('Fleet, '+text);
    if(!index){
      await geometry(page,320,350);
      assert.ok(await input.evaluate(el=>el===document.activeElement));
      await page.keyboard.press('Tab');
      assert.ok(await button('Send').evaluate(el=>{
        const style=getComputedStyle(el);
        return el===document.activeElement && el.matches(':focus-visible') &&
          (style.outlineStyle!=='none' && parseFloat(style.outlineWidth)>0 || style.boxShadow!=='none');
      }));
      await page.keyboard.press('Enter');
      await page.setViewportSize({width:390,height:844});
    }else await button('Send').tap();
    const {instruction,receipt}=await listening;
    assert.equal(instruction,text);
    assert.ok(await button('Send').isDisabled());
    assert.ok(await button('Manager settings').isDisabled());
    assert.equal(await input.isEditable(),false);
    await server.call('reply_to_phone',{receipt,answer});
    await log.getByText(answer,{exact:true}).waitFor({state:'visible'});
    assert.equal(await input.inputValue(),'');
  }
  await server.call('wait_for_phone',{stop:true});
  await capture(page,'conversation');
  if(process.env.FLEET_MANAGER_SCREENSHOT)await page.screenshot({path:process.env.FLEET_MANAGER_SCREENSHOT});
  await input.fill('Fleet, review my last change');
  await button('Manager settings').tap();
  assert.ok(await primary.isChecked());
  assert.ok(await page.getByRole('checkbox',{name:/atlas.*Session 2/i}).isChecked());
  assert.equal(await page.getByRole('checkbox',{name:/atlas.*Session 1/i}).isChecked(),false);
  await button('Back to chat').tap();
  assert.equal(await input.inputValue(),'Fleet, review my last change');
  for(const [,answer] of turns)await log.getByText(answer,{exact:true}).waitFor();
  await button('Manager settings').tap();
  await button('Disable manager').tap();
  await primary.waitFor({state:'attached'});
  await page.waitForFunction(()=>document.querySelector('input[type="radio"]')&&!document.querySelector('input[type="radio"]:checked'));
  assert.equal(await input.count(),0);
  assert.equal(posts.filter(path=>path==='/dev/manager/turn').length,2);
  assert.deepEqual(errors,[]);
}

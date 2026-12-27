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

if (process.argv[2] === '--browser') {
  check(process.argv[3]).catch(err => { console.error(err.message); process.exitCode = 1; });
} else for (const manager of [false,true]) test(manager?'manager setup stays in one tab and receives two replies':'configured current chat opens the local grant directly, once', {timeout: 65000}, async t => {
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
    const context=await browser.newContext({viewport:{width:390,height:844}});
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
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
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

async function checkManager(page,server,errors,posts) {
  await page.getByRole('link',{name:'Open voice manager'}).click();
  await page.getByRole('radio',{name:/lead/}).check();
  await page.getByRole('button',{name:'Save voice manager'}).click();
  const input=page.locator('#turn');
  await input.waitFor({state:'visible'});
  for(const [index,answer] of ['The build passed.','I checked the local project.'].entries()){
    const listening=server.call('wait_for_phone',index?{continueListening:true}:{listenMinutes:1});
    const text=index?'which project did you check':'how did the build go';
    await input.fill('Fleet, '+text);
    await page.getByRole('button',{name:'Send',exact:true}).click();
    const {instruction,receipt}=await listening;
    assert.equal(instruction,text);
    await server.call('reply_to_phone',{receipt,answer});
    await page.getByText('Manager lead: '+answer,{exact:true}).waitFor({state:'visible'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if(!index&&process.env.FLEET_MANAGER_SCREENSHOT)
      await page.screenshot({path:process.env.FLEET_MANAGER_SCREENSHOT,fullPage:true});
    await page.setViewportSize({width:1200,height:850});
  }
  await server.call('wait_for_phone',{stop:true});
  assert.equal(posts.filter(path=>path==='/dev/manager/turn').length,2);
  assert.deepEqual(errors,[]);
}

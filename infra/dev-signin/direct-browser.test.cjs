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
} else test('configured current chat opens the local grant directly, once', {timeout: 65000}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-direct-'));
  const env = {...process.env, TEMP: dir, TMP: dir, TMPDIR: dir};
  delete env.NODE_TEST_CONTEXT;
  const server = spawn(process.execPath, [path.join(__dirname,'start.cjs')], {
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
    const pages=[], launches=[], docs=[], posts=[];
    context.on('page',p=>pages.push(p));
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    await context.route('**/*',route=>{
      const request=route.request(), url=new URL(request.url());
      if(url.hostname!=='127.0.0.1'||url.protocol!=='https:')return route.abort();
      if(request.isNavigationRequest())docs.push(url.pathname);
      if(request.method()==='POST')posts.push(url.pathname);
      return route.continue();
    });
    const runtime=createRuntime({stateDirectory:path.join(os.tmpdir(),'isolated-state'),pollIntervalMs:100});
    server=createServer({
      provider:'codex',runtime,requestSetup,
      identify:()=>({localIdentity:'disposable-host-thread',workspace:plugin}),
      browser:async (url,kind)=>{
        launches.push(kind);
        assert.equal(kind,'owner');
        assert.equal(new URL(url).pathname,'/device');
        await page.goto(url);
      },
    });
    assert.equal((await server.call('link_this_chat',{})).state,'pending');
    await page.locator('#approve').waitFor({state:'visible'});
    assert.equal(await page.locator('#signin,#welcome').count(),0);
    assert.equal(await page.locator('#review').isVisible(),true);
    assert.match(await page.locator('#sessions').innerText(),/codex/i);
    assert.equal(await page.locator('input[value=read]').isChecked(),true);
    assert.deepEqual(posts,['/dev/preview']);
    assert.equal((await server.call('status',{})).state,'pending');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if(process.env.FLEET_DIRECT_SCREENSHOT)await page.screenshot({path:process.env.FLEET_DIRECT_SCREENSHOT,fullPage:true});
    await page.locator('#approve').click();
    await page.locator('#complete').waitFor({state:'visible'});
    assert.deepEqual(posts,['/dev/preview','/dev/approve']);
    assert.deepEqual(docs,['/device']);
    assert.deepEqual(launches,['owner']);
    assert.equal(pages.length,1);
    assert.equal(pages[0],page);
    for(let i=0;i<100;i++){
      if(['linked','online'].includes((await server.call('status',{})).state))return;
      await new Promise(r=>setTimeout(r,150));
    }
    assert.fail('The plugin did not claim the approved grant.');
  } finally {
    await server?.close();
    await browser.close();
  }
}

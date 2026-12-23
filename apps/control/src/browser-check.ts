import { chromium, type Browser } from 'playwright-core';
import { PGlite } from '@electric-sql/pglite';
import { EventEmitter, once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createApp } from './main';
import { migrate } from './database';
import { JobStore } from './jobs';
import { ApprovalStore } from './approvals';

const voiceSocket = 'wss://voice.example.invalid:8443';
const voiceHttps = 'https://voice.example.invalid:8443';

async function checkAccountPortal(browser: Browser, origin: string) {
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  page.setDefaultTimeout(8000);
  let authenticated = true;
  let linked = false;
  const writes: string[] = [];
  const binding = 'fixture-binding';
  try {
    await page.route(url => url.origin !== origin || url.pathname === '/cdn-cgi/access/logout', route => route.abort());
    await page.route('**/api/account', route => route.fulfill({
      json: authenticated ? { authenticated: true, email: 'owner@example.invalid' } : { authenticated: false },
    }));
    await page.route('**/api/plugins', route => route.fulfill({ json: { plugins: authenticated ? [{
      name: 'work', actions: [{ name: 'status', targets: ['atlas'] }], binding, linked,
    }] : [] } }));
    await page.route('**/api/plugins/work/*', route => {
      const request = route.request();
      const operation = new URL(request.url()).pathname.split('/').at(-1);
      if (!authenticated || request.method() !== 'POST' || request.postDataJSON()?.binding !== binding ||
          (operation !== 'link' && operation !== 'unlink')) return route.abort();
      linked = operation === 'link';
      writes.push(operation);
      return route.fulfill({ json: { linked } });
    });
    await page.goto(origin + '/login.html?return=https://unlisted.example.invalid/');
    await page.getByText('owner@example.invalid', { exact: true }).waitFor();
    const signOut = await page.getByRole('link', { name: 'Sign out', exact: true }).getAttribute('href');
    if (signOut !== '/cdn-cgi/access/logout') throw Error('Unexpected logout target');
    const continueLink = page.getByRole('link', { name: 'Continue to Fleet' });
    if (await continueLink.getAttribute('href') !== '/') throw Error('Continue target must be the Fleet dashboard');
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Account portal overflows on mobile');
    await continueLink.click();
    await page.waitForURL(origin + '/');
    const account = page.getByRole('link', { name: 'Account', exact: true });
    if (await account.getAttribute('href') !== '/login.html') throw Error('Missing dashboard account link');
    await page.getByText('More tools', { exact: true }).click();
    const apps = page.getByRole('region', { name: 'Connected apps' });
    await apps.getByText('atlas', { exact: true }).waitFor();
    if (writes.length || await apps.getByText(binding, { exact: true }).count()) throw Error('App links mutated or exposed the binding before activation');
    await apps.getByRole('button', { name: 'Connect work' }).click();
    await apps.getByText('Connected', { exact: true }).waitFor();
    await apps.getByRole('button', { name: 'Disconnect work' }).click();
    await apps.getByText('Disconnected', { exact: true }).waitFor();
    if (writes.join(',') !== 'link,unlink') throw Error('Expected one link and one unlink');
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Connected apps overflows on mobile');

    authenticated = false;
    await page.goto(origin + '/login.html');
    await page.getByText('No verified owner session is available.').waitFor();
    if (await page.getByRole('link').count()) throw Error('Signed-out portal rendered an account action');
    await Promise.all([
      page.waitForResponse(origin + '/api/account'),
      page.waitForResponse(origin + '/api/plugins'),
      page.goto(origin),
    ]);
    await page.getByRole('heading', { name: 'Agents' }).waitFor();
    await page.getByText('More tools', { exact: true }).click();
    if (await account.count() || await apps.count()) throw Error('Signed-out dashboard rendered account controls');
    console.log('PASS: Mobile account portal and explicit app linking through mocked owner routes');
  } finally { await page.close(); }
}

async function checkVoicePolicy(browser: Browser, origin: string) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    const signaling = new EventEmitter();
    await page.route(url => url.origin !== origin, route => {
      const url = new URL(route.request().url());
      if (url.origin === voiceHttps && url.pathname === '/rtc/validate') {
        return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': origin } });
      }
      return route.abort();
    });
    await page.route('**/api/voice/token', route => route.fulfill({ json: {
      url: voiceSocket, token: 'fixture-only', expiresAt: Date.now() + 60000,
    } }));
    await page.routeWebSocket(url => url.host !== new URL(origin).host, route => {
      if (new URL(route.url()).origin === voiceSocket) signaling.emit('open');
      // Never forward the voice WebSocket to a real server.
      return route.close({ code: 1000, reason: 'Signaling fixture' });
    });
    await page.addInitScript(() => {
      const probe = { microphones: 0, violations: [] as string[] };
      Object.defineProperty(window, '__fleetPolicyProbe', { value: probe });
      document.addEventListener('securitypolicyviolation', event => {
        probe.violations.push(event.effectiveDirective + ' ' + event.blockedURI);
      });
      if (navigator.mediaDevices) {
        navigator.mediaDevices.getUserMedia = async () => {
          probe.microphones++;
          throw Error('Fixture forbids opening a microphone');
        };
      }
    });
    const socket = page.waitForEvent('websocket', { predicate: connection =>
      new URL(connection.url()).host === new URL(origin).host && new URL(connection.url()).pathname === '/socket.io/',
    });
    await page.goto(origin);
    await page.locator('.connection.online').waitFor();
    await socket;
    const open = once(signaling, 'open', { signal: AbortSignal.timeout(8000) });
    await Promise.all([open, page.getByRole('button', { name: 'Join voice' }).click()]);
    const validate = await page.evaluate(url => fetch(url).then(response => response.ok),
      voiceHttps + '/rtc/validate');
    if (!validate) throw Error('Configured HTTPS signaling endpoint was blocked');
    const permitted = await page.evaluate(() => Reflect.get(window, '__fleetPolicyProbe') as {
      microphones: number; violations: string[];
    });
    if (permitted.microphones || permitted.violations.length) throw Error('Unexpected microphone attempt or CSP violation');

    await page.evaluate(() => {
      void fetch('https://unlisted.example.invalid/').catch(() => {});
    });
    await page.waitForFunction(() => Reflect.get(window, '__fleetPolicyProbe').violations.some(
      (violation: string) => violation.replace(/\/$/, '') === 'connect-src https://unlisted.example.invalid',
    ));
    console.log('PASS: Built dashboard, same-origin WebSocket and exact voice signaling work under CSP');
  } finally { await page.close(); }
}

async function check() {
  const db = new PGlite();
  await migrate(sql => db.exec(sql));
  const previous = process.env.LIVEKIT_URL;
  process.env.LIVEKIT_URL = voiceSocket;
  const { app, io } = await createApp(new JobStore(db), undefined, 'fixture', new ApprovalStore(db)).finally(() => {
    if (previous === undefined) delete process.env.LIVEKIT_URL;
    else process.env.LIVEKIT_URL = previous;
  });
  await app.listen(0,'127.0.0.1');
  try {
    const browser = await chromium.launch({channel:'chrome', headless:true});
    try {
      const url = await app.getUrl();
      await checkAccountPortal(browser, url);
      await checkVoicePolicy(browser, url);
      const first = await browser.newPage({viewport:{width:1280,height:900}});
      const second = await browser.newPage({viewport:{width:390,height:844}});
      await mkdir('artifacts',{recursive:true});
      for (const page of [first,second]) {
        page.setDefaultTimeout(8000);
        await page.goto(url);
        await page.locator('.connection.online').waitFor();
        await page.getByText('No active tasks.', {exact:true}).waitFor();
        await page.getByText('Simulation', {exact:true}).waitFor();
        await page.getByRole('button', {name:'Join voice'}).waitFor();
        await page.getByLabel('Type a command').waitFor({state:'hidden'});
        await page.getByLabel('Job description').waitFor({state:'hidden'});
      }
      const goal = 'Check the workspace with a temporary file';
      await second.locator('.tools > summary').click();
      await second.locator('.voice-controls summary').click();
      await second.getByLabel('Digest',{exact:true}).check();
      await first.getByRole('button',{name:'New task',exact:true}).click();
      await first.getByLabel('Job description').fill(goal);
      await first.getByRole('button',{name:'Queue job',exact:true}).click();
      await second.getByText(goal,{exact:true}).first().click();
      await second.getByText('Fixture passed',{exact:true}).waitFor();
      await first.getByText(goal,{exact:true}).first().click();
      await first.getByText('Fixture passed',{exact:true}).waitFor();
      await first.locator('.tools > summary').click();
      await first.getByText('Task 1 is finished.', {exact:true}).waitFor();
      await second.getByRole('button',{name:/queued updates \(1\)/}).click();
      await second.getByText('Task 1 is finished.',{exact:true}).waitFor();
      await second.locator('.voice-controls summary').click();
      for (const page of [first,second]) {
        await page.locator('.evidence').filter({hasText:'Temporary file write and readback'}).waitFor();
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Horizontal overflow');
      }
      // A named instruction must not target a sole unrelated active task.
      const routing = await browser.newPage();
      let instructions = 0;
      let queueRequests = 0;
      await routing.route('**/api/jobs/*/instructions', async route => { instructions++; await route.abort(); });
      await routing.route('**/api/jobs', async route => {
        if (route.request().method() === 'GET') return route.fulfill({json:[{id:'00000000-0000-4000-8000-000000000001',taskNumber:99,goal:'Unrelated task',status:'running',project:'other',agentProvider:'codex',createdAt:new Date().toISOString()}]});
        queueRequests++;
        return route.abort();
      });
      await routing.goto(url);
      const agentRow = routing.getByRole('button',{name:/Task #99 Unrelated task/});
      await agentRow.getByText('other',{exact:true}).waitFor();
      await agentRow.getByText('Codex',{exact:true}).waitFor();
      await agentRow.getByText('running',{exact:true}).waitFor();
      await routing.locator('.tools > summary').click();
      await routing.getByLabel('Type a command').fill('tell project atlas to fix login');
      await routing.getByRole('button',{name:'Send',exact:true}).click();
      await routing.locator('.command-result').getByText('Use the native headset call for named projects.').waitFor();
      if (instructions !== 0) throw Error('Named steering sent an instruction to an unrelated task');
      for (const command of ['start session login on project atlas to review the form', 'list sessions', 'check session login', 'tell session login to check the layout']) {
        await routing.getByLabel('Type a command').fill(command);
        await routing.getByRole('button',{name:'Send',exact:true}).click();
        await routing.locator('.command-result').getByText('Use Join voice or the native headset call for named sessions.').waitFor();
      }
      await routing.getByLabel('Type a command').fill('tell session atlas on cloud to check the layout');
      await routing.getByRole('button',{name:'Send',exact:true}).click();
      await routing.locator('.command-result').getByText('Use Join voice or the native headset call for configured connector sessions.').waitFor();
      if (instructions !== 0 || queueRequests !== 0) throw Error('Named sessions fell through to ordinary task routes');
      await routing.close();

      await first.getByRole('button',{name:'Test approval',exact:true}).click();
      const approval = second.getByRole('region',{name:'Pending approvals'});
      await approval.getByText('Task #2',{exact:true}).waitFor();
      await approval.getByRole('button',{name:'Review approval'}).click();
      await approval.getByRole('button',{name:'Confirm approval'}).waitFor();
      await approval.getByRole('button',{name:'Back',exact:true}).click();
      await approval.getByRole('button',{name:'Deny',exact:true}).click();
      await approval.waitFor({state:'hidden'});
      await first.screenshot({path:'artifacts/desktop.png',fullPage:true});
      await second.screenshot({path:'artifacts/mobile.png',fullPage:true});
      console.log('PASS: desktop submitted, mobile received, both rendered fixture result');
    } finally { await browser.close(); }
  } finally { await io.close(); await app.close(); await db.close(); }
}
void check();

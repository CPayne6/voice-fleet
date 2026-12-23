'use strict';

const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { get } = require('node:http');
const path = require('node:path');
const test = require('node:test');

test('USB simulation serves guarded transcripts on an alternate loopback port', { timeout: 20000 }, async t => {
  const child = fork(path.join(__dirname, 'demo-usb.cjs'), ['--port', '0'], {
    silent: true,
    env: {
      ...process.env,
      PGHOST: 'environment-must-not-be-used.invalid',
      FLEET_CONNECTORS_FILE: 'must-not-load-connector-config',
      FLEET_UI: 'must-not-use-static-assets-override',
      LIVEKIT_URL: 'wss://environment-must-not-be-used.invalid',
    },
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  child.stderr.resume();
  const origin = await new Promise((resolve, reject) => {
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk;
      const match = /Fleet USB simulation: (http:\/\/127\.0\.0\.1:[0-9]+)\/fixture/.exec(stdout);
      if (match) resolve(match[1]);
    });
    exited.then(([status]) => reject(Error('USB fixture exited before readiness (' + status + ')')), reject);
  });
  const request = (route, options) => fetch(origin + route, { signal: AbortSignal.timeout(3000), ...options });
  assert.notEqual(new URL(origin).port, '3215');
  assert.deepEqual(await (await request('/api/local-fixture/info')).json(), {
    mode: 'simulation', protocol: 'fleet-usb-fixture-v1',
  });
  assert.deepEqual(await (await request('/health')).json(), { status: 'ok', simulation: true });
  assert.deepEqual(await (await request('/api/jobs')).json(), []);
  assert.match(await (await request('/fixture')).text(), /Fleet USB simulation/);
  assert.equal((await request('/fixture.js')).status, 200);
  const badHost = route => new Promise((resolve, reject) => {
    const req = get(origin + route, { headers: { Host: 'outside.example.invalid' }, signal: AbortSignal.timeout(3000) },
      res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  assert.equal(await badHost('/'), 403);
  assert.equal(await badHost('/api/local-fixture/info'), 403);
  assert.ok(await badHost('/socket.io/?EIO=4&transport=polling') >= 400);
  assert.equal((await request('/api/local-fixture/info', { headers: { Origin: 'https://outside.example.invalid' } })).status, 403);

  const post = (text, headers = {}) => request('/api/local-fixture/transcript', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ text }),
  });
  async function ask(text, expected, headers) {
    const response = await post(text, headers);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { reply: expected });
  }
  await ask('list sessions on cloud', 'Sessions on cloud: atlas.');
  await ask('check session atlas on lab', 'Session atlas on lab is running. Follow-ups are disabled.', { Origin: origin });
  await ask('tell session atlas on lab to review the fixture', 'Follow-ups are disabled for atlas on lab.');
  await ask('tell session atlas on cloud to review the fixture', 'Instruction accepted for atlas on cloud.');
  assert.equal((await post('tell session atlas on cloud to review', { Origin: 'https://outside.example.invalid' })).status, 403);
  assert.equal((await post(null)).status, 400);
  assert.equal((await post('x'.repeat(9000))).status, 413);
  assert.deepEqual(await (await request('/api/local-fixture/deliveries')).json(), { cloud: 1, lab: 0 });
  assert.equal((await request('/api/voice/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).status, 503);
});

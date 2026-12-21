import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createApp } from './main';

function settings(t: TestContext, overrides: Record<string, string | undefined>) {
  const originals = Object.fromEntries(Object.keys(overrides).map(name => [name, process.env[name]]));
  const apply = (values: typeof overrides) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  apply(overrides);
  t.after(() => apply(originals));
}

function directive(response: Response, name: string) {
  const policy = response.headers.get('content-security-policy');
  assert.ok(policy);
  const match = policy.split(';').map(source => source.trim().split(/\s+/)).find(source => source[0] === name);
  return match?.slice(1);
}

test('Nest adds strict headers without changing access checks or broadening allowed connections', async t => {
  settings(t, { NODE_ENV: 'production', LIVEKIT_URL: 'wss://voice.example.invalid:8443' });
  const { app, io } = await createApp(undefined, async token => {
    assert.equal(token, 'owner-fixture');
    return 'owner@example.invalid';
  });
  t.after(async () => { await io.close(); await app.close(); });
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  const auth = { 'Cf-Access-Jwt-Assertion': 'owner-fixture' };
  const health = await fetch(origin + '/health');
  const denied = await fetch(origin + '/api/worker');
  const accepted = await fetch(origin + '/api/worker', { headers: auth });
  const crossOrigin = await fetch(origin + '/api/voice/token', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Origin: 'https://untrusted.example.invalid' },
    body: '{}',
  });
  const wrongType = await fetch(origin + '/api/voice/token', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'text/plain', Origin: origin },
    body: '{}',
  });
  assert.equal(health.status, 200);
  assert.equal(denied.status, 401);
  assert.equal(accepted.status, 200);
  assert.equal(crossOrigin.status, 403);
  assert.equal(wrongType.status, 403);
  for (const response of [health, denied, accepted, crossOrigin, wrongType]) {
    assert.deepEqual(directive(response, 'connect-src'), ["'self'", 'wss://voice.example.invalid:8443', 'https://voice.example.invalid:8443']);
    assert.deepEqual(directive(response, 'script-src'), ["'self'"]);
    assert.deepEqual(directive(response, 'style-src'), ["'self'"]);
    assert.deepEqual(directive(response, 'frame-ancestors'), ["'none'"]);
    assert.deepEqual(directive(response, 'object-src'), ["'none'"]);
    assert.equal(directive(response, 'upgrade-insecure-requests'), undefined);
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('strict-transport-security') ?? '', /^max-age=\d+$/);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.match(response.headers.get('cache-control') ?? '', /private, no-store/);
    await response.text();
  }
});

test('invalid or wildcard signaling settings do not add CSP sources', async t => {
  settings(t, { NODE_ENV: 'development', LIVEKIT_URL: 'wss://*.example.invalid' });
  const { app, io } = await createApp();
  t.after(async () => { await io.close(); await app.close(); });
  await app.listen(0, '127.0.0.1');
  const response = await fetch((await app.getUrl()) + '/health');
  assert.deepEqual(directive(response, 'connect-src'), ["'self'"]);
  assert.equal(response.headers.get('strict-transport-security'), null);
  await response.text();
});

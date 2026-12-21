'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createGateway, checkKeys } = require('./server');

test('only configured provider keys are required and all configured keys must be readable', () => {
  const openai = { REQUIRE_OPENAI: '1' };
  const anthropic = { REQUIRE_ANTHROPIC: '1' };
  const single = path => path.endsWith('/openai_key') ? 'fixture\n' : '';
  assert.equal(checkKeys({}, single), false);
  assert.equal(checkKeys(openai, single), true);
  assert.equal(checkKeys(anthropic, single), false);
  assert.equal(checkKeys(anthropic, path => path.endsWith('/anthropic_key') ? 'fixture' : ''), true);
  assert.equal(checkKeys({...openai, ...anthropic}, single), false);
  assert.equal(checkKeys({...openai, ...anthropic}, () => 'fixture'), true);
  assert.equal(checkKeys(openai, () => { throw Error(); }), false);
  assert.equal(checkKeys(openai, () => 'one\ntwo'), false);
  assert.equal(checkKeys(openai, () => require('node:fs').readFileSync(__dirname+'/disabled.key','utf8')), false);
});

async function listen(server) { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); return `http://127.0.0.1:${server.address().port}`; }
async function close(server) { await new Promise(resolve => server.close(resolve)); }

test('fixed routes, secret headers, streamed output, redirects and failures', async () => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    req.resume();
    if (req.url === '/v1/messages/count_tokens') { res.writeHead(302, { location: 'http://example.invalid/' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-private': 'hidden' });
    res.write('first'); setTimeout(() => res.end('second'), 30);
  });
  const target = new URL(await listen(upstream));
  const request = (options, callback) => http.request({ ...options, hostname: target.hostname, port: target.port }, callback);
  const gateway = createGateway({ request, readSecret: path => path.endsWith('openai_key') ? 'open-secret\n' : 'anth-secret\n' });
  const base = await listen(gateway);
  try {
    const post = path => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'attacker', 'x-api-key': 'attacker', 'x-extra': 'hidden' }, body: '{}' });
    assert.equal((await post('/v1/responses?x=1')).status, 404);
    assert.equal((await post('/v1/messages?beta=false')).status, 404);
    assert.equal((await post('/v1/messages?beta=true&x=1')).status, 404);
    assert.equal((await fetch(base + '/v1/responses')).status, 404);
    assert.equal((await fetch(base + '/v1/responses', { method: 'POST', body: 'x' })).status, 415);
    const response = await post('/v1/responses');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-private'), null);
    const reader = response.body.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), 'first');
    assert.equal(new TextDecoder().decode((await reader.read()).value), 'second');
    assert.equal(seen[0].headers.authorization, 'Bearer open-secret');
    assert.equal(seen[0].headers['x-extra'], undefined);
    assert.equal((await post('/v1/messages?beta=true')).status, 200);
    assert.equal(seen[1].url, '/v1/messages?beta=true');
    assert.equal(seen[1].headers['x-api-key'], 'anth-secret');
    assert.equal(seen[1].headers['anthropic-version'], '2023-06-01');
    assert.equal((await post('/v1/messages/count_tokens')).status, 502);
  } finally { gateway.closeAllConnections(); upstream.closeAllConnections(); await close(gateway); await close(upstream); }
});

test('missing secrets and unreachable upstream fail closed', async () => {
  const unavailable = createGateway({ readSecret: () => { throw Error('missing'); } });
  const base = await listen(unavailable);
  try { assert.equal((await fetch(base + '/v1/responses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 503); }
  finally { unavailable.closeAllConnections(); await close(unavailable); }
  const broken = createGateway({ readSecret: () => 'fixture', request: (opts, cb) => http.request({ ...opts, hostname: '127.0.0.1', port: 1 }, cb) });
  const url = await listen(broken);
  try { assert.equal((await fetch(url + '/v1/responses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 502); }
  finally { broken.closeAllConnections(); await close(broken); }
});

'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const { createFixture } = require('./server.cjs');

test('loopback fixtures return exact scoped read results', async t => {
  const agentToken = randomBytes(24).toString('hex');
  const buildToken = randomBytes(24).toString('hex');
  assert.throws(() => createFixture({ agentToken, buildToken: agentToken }));
  const server = createFixture({ agentToken, buildToken });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  assert.equal(server.address().address, '127.0.0.1');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port + '/v1/queries/';
  const agent = 'status?target=fixture-agent-atlas';
  const build = 'health?target=fixture-build-release';
  const request = (route, token, extra = {}) => fetch(base + route, {
    ...extra, signal: AbortSignal.timeout(4000),
    headers: { ...(token && { Authorization: 'Bearer ' + token }), ...extra.headers },
  });
  for (const [route, token, expected] of [
    [agent, agentToken, { action: 'status', target: 'fixture-agent-atlas', generation: 'fixture-atlas-v1', state: 'running' }],
    [build, buildToken, { action: 'health', target: 'fixture-build-release', generation: 'fixture-release-v1', state: 'healthy' }],
  ]) {
    const response = await request(route, token);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), expected);
  }
  assert.equal((await request(agent)).status, 401);
  assert.equal((await request(agent, buildToken)).status, 401);
  assert.equal((await request(build, agentToken)).status, 401);
  assert.equal((await request('status?target=atlas', agentToken)).status, 404);
  assert.equal((await request(agent + '&target=fixture-build-release', agentToken)).status, 400);
  assert.equal((await request(agent + '&page=1', agentToken)).status, 400);
  assert.equal((await request('submit?target=fixture-agent-atlas', agentToken)).status, 404);
  assert.equal((await request(agent, agentToken, { method: 'POST' })).status, 405);
  assert.equal((await request(agent, agentToken, { headers: { Origin: 'https://elsewhere.invalid' } })).status, 403);
});

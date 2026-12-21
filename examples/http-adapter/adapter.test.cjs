'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const test = require('node:test');
const { HttpSessionConnector } = require('../../packages/fleet/dist/session-connector');
const { createAdapter } = require('./adapter.cjs');

const target = '../X/+ café?#%';
const other = '../x/+ café?#%';
const viewer = 'read-only';
const hidden = 'hidden';
const message = 'Check the LOGIN form.\nPreserve spacing  here.';
const input = { message, idempotencyKey: 'turn-001' };

// Test double only. The synchronous block models ONE provider-owned transaction.
// The real provider must durably commit its receipt with the exact target handoff.
function mockProvider(grant) {
  const rows = new Map([target, other, viewer, hidden].map(sessionId => [sessionId, {
    accountId: grant.accountId, sessionId, generation: 'original',
    state: 'running', ignored: false, canFollowUp: true, title: 'private pane title',
  }]));
  const deliveries = [];
  const receipts = new Map();
  return {
    rows, deliveries, authorized: true,
    read(scopes) {
      // Deliberately return extra rows to test the adapter's output filtering.
      assert.ok(scopes.every(scope => scope.grantId === grant.grantId));
      return [...rows.values()];
    },
    acceptIfRunning({ accountId, grantId, sessionId, generation, message, idempotencyKey, noRevive }) {
      const scope = grant.sessions.find(item => item.sessionId === sessionId);
      if (!this.authorized || accountId !== grant.accountId || grantId !== grant.grantId ||
          scope?.allowFollowUp !== true || scope.generation !== generation || noRevive !== true) {
        return { kind: 'denied' };
      }
      const key = JSON.stringify([accountId, grantId, idempotencyKey]);
      const prior = receipts.get(key);
      if (prior) {
        if (prior.sessionId !== sessionId || prior.message !== message || prior.generation !== generation) {
          return { kind: 'conflict' };
        }
        return { ...prior, kind: 'replayed' };
      }
      const row = rows.get(sessionId);
      if (!row || row.accountId !== accountId) return { kind: 'not-found' };
      if (row.generation !== generation || row.state !== 'running' || row.ignored !== false ||
          row.canFollowUp !== true) return { kind: 'conflict' };
      const receipt = { sessionId, generation, message, idempotencyKey, requestId: randomUUID() };
      deliveries.push({ sessionId, generation, message, requestId: receipt.requestId });
      receipts.set(key, receipt);
      if (this.loseNextReply) {
        this.loseNextReply = false;
        throw Error('Synthetic failure after acceptance');
      }
      return { ...receipt, kind: 'accepted' };
    },
  };
}

async function setup(t) {
  const token = randomBytes(32).toString('base64url');
  const grant = {
    accountId: 'one', grantId: 'fleet',
    sessions: [target, other, viewer].map(sessionId => ({
      sessionId, name: 'shared', generation: 'original', allowFollowUp: sessionId !== viewer,
    })),
  };
  const provider = mockProvider(grant);
  const authenticate = value => value === token ? grant : null;
  const server = createServer(createAdapter({ authenticate, provider }));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const client = new HttpSessionConnector({ baseUrl, token });
  return { baseUrl, token, client, provider, grant };
}

test('production connector delivers once to the exact opaque ID across retries and concurrent duplicates', async t => {
  const { client, provider } = await setup(t);
  assert.deepEqual(await client.listSessions(), [target, other, viewer].map(id => ({
    id, name: 'shared', state: 'running', canFollowUp: id !== viewer,
  })));
  assert.deepEqual(await client.inspectProgress(target), { sessionId: target, state: 'running', canFollowUp: true });
  const [a, b] = await Promise.all([client.sendFollowUp(target, input), client.sendFollowUp(target, input)]);
  assert.deepEqual(a, b);
  assert.deepEqual(provider.deliveries, [{ sessionId: target, generation: 'original', message, requestId: a.requestId }]);
  await assert.rejects(client.sendFollowUp(other, input), { code: 'conflict' });
  await assert.rejects(client.sendFollowUp(target, { ...input, message: message + ' ' }), { code: 'conflict' });
  assert.equal(provider.deliveries.length, 1);

  provider.loseNextReply = true;
  const next = { ...input, idempotencyKey: 'turn-002' };
  await assert.rejects(client.sendFollowUp(other, next), { code: 'unavailable', status: 503 });
  provider.rows.get(other).state = 'stopped';
  const replay = await client.sendFollowUp(other, next);
  assert.equal(replay.requestId, provider.deliveries[1].requestId);
  assert.equal(provider.deliveries.length, 2);
  assert.equal(provider.rows.get(other).state, 'stopped');
  provider.authorized = false;
  await assert.rejects(client.sendFollowUp(other, next), { code: 'denied' });
});

test('session and provider gates hold even when the previously visible target changes before acceptance', async t => {
  const { client, provider } = await setup(t);
  const original = provider.rows.get(target);
  for (const change of [
    { state: 'stopped' }, { state: 'idle' }, { state: 'waiting' }, { state: 'completed' },
    { state: 'failed' }, { state: 'cancelled' }, { ignored: true }, { generation: 'replacement' },
    { canFollowUp: false }, { accountId: 'another' },
  ]) {
    provider.rows.set(target, original);
    assert.equal((await client.inspectProgress(target)).canFollowUp, true);
    const changed = { ...original, ...change };
    provider.rows.set(target, changed);
    await assert.rejects(client.sendFollowUp(target, input), { code: change.accountId ? 'not-found' : 'conflict' });
    assert.deepEqual(provider.rows.get(target), { ...original, ...change });
    assert.equal((await client.listSessions()).some(row => row.id === target && row.canFollowUp), false);
  }
  provider.rows.delete(target);
  await assert.rejects(client.sendFollowUp(target, input), { code: 'not-found' });
  assert.equal(provider.rows.has(target), false);
  assert.deepEqual(provider.deliveries, []);
});

test('authorization, opaque scope and strict wire validation fail closed', async t => {
  const { client, baseUrl, token, provider, grant } = await setup(t);
  const unauthorized = new HttpSessionConnector({ baseUrl, token: randomUUID() });
  await assert.rejects(unauthorized.listSessions(), { code: 'denied' });
  await assert.rejects(unauthorized.inspectProgress(target), { code: 'denied' });
  await assert.rejects(unauthorized.sendFollowUp(target, input), { code: 'denied' });
  for (const id of [hidden, 'shared', target.normalize('NFD')]) {
    await assert.rejects(client.inspectProgress(id), { code: 'not-found' });
    await assert.rejects(client.sendFollowUp(id, input), { code: 'not-found' });
  }
  await assert.rejects(client.sendFollowUp(viewer, input), { code: 'denied' });
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const follow = (body, key = 'turn-003') => fetch(baseUrl + '/v1/sessions/follow-ups', {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': key }, body,
  });
  const valid = { sessionId: target, message };
  for (const body of ['{', JSON.stringify({ ...valid, noRevive: false }), JSON.stringify({ ...valid, generation: 'other' }),
    JSON.stringify({ ...valid, message: 'x'.repeat(8193) }), Buffer.from([255]), 'x'.repeat(65537)]) {
    assert.equal((await follow(body)).status, 400);
  }
  assert.equal((await follow(JSON.stringify(valid), 'bad key')).status, 400);
  const ambiguous = await fetch(baseUrl + '/v1/sessions/progress?sessionId=a&sessionId=b', { headers });
  assert.equal(ambiguous.status, 400);
  delete provider.acceptIfRunning;
  assert.equal((await client.inspectProgress(target)).canFollowUp, false);
  await assert.rejects(client.sendFollowUp(target, input), { code: 'denied' });
  grant.sessions.push(grant.sessions[0]);
  await assert.rejects(client.listSessions(), { code: 'unavailable' });
  assert.deepEqual(provider.deliveries, []);
});

test('provider-private fields and error details never enter the v1 response', async t => {
  const { baseUrl, client, provider, token } = await setup(t);
  const headers = { authorization: 'Bearer ' + token };
  const response = await fetch(baseUrl + '/v1/sessions', { headers });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { sessions } = await response.json();
  for (const session of sessions) {
    assert.deepEqual(Object.keys(session).sort(), ['canFollowUp', 'id', 'name', 'state']);
  }
  provider.acceptIfRunning = command => ({
    ...command, kind: 'accepted', requestId: 'receipt', generation: 'wrong-workspace',
  });
  await assert.rejects(client.sendFollowUp(target, input), { code: 'unavailable', status: 503 });
  provider.read = () => { throw Error('private diagnostic'); };
  const failure = await fetch(baseUrl + '/v1/sessions', { headers });
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), {});
});

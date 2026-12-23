import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';
import { loadPlugins, pluginsFromSettings } from './plugins';

const target = { alias: 'atlas', id: '../opaque/one + &?=#', generation: 'pin/private' };
const action = { name: 'status', targets: [target] };
const plugin = { name: 'ci', baseUrl: 'https://example.invalid', token: 'fixture-only', actions: [action] };
const reply = { action: 'status', target: target.id, generation: target.generation, state: 'running' };
const denied = { message: 'Plugin query unavailable' };
const invalid = { message: 'Invalid plugin configuration' };

test('a grant cannot follow another credential, scope or conversation', () => {
  const binding = (changes: Partial<typeof plugin>) =>
    pluginsFromSettings({ plugins: [{ ...plugin, ...changes }] }).catalog()[0].binding;
  const original = binding({});
  assert.equal(binding({}), original);
  assert.notEqual(binding({ token: 'other-fixture' }), original);
  assert.notEqual(binding({ baseUrl: 'https://another.invalid' }), original);
  assert.notEqual(binding({ actions: [{ ...action, name: 'health' }] }), original);
  assert.notEqual(binding({ actions: [{ ...action, targets: [{ ...target, generation: 'next' }] }] }), original);
});

async function fixture(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api';
  return pluginsFromSettings({ plugins: [{ ...plugin, baseUrl }] });
}

test('plugin file is optional and private paths are never disclosed', t => {
  const previous = process.env.FLEET_PLUGINS_FILE;
  t.after(() => {
    if (previous === undefined) delete process.env.FLEET_PLUGINS_FILE;
    else process.env.FLEET_PLUGINS_FILE = previous;
  });
  delete process.env.FLEET_PLUGINS_FILE;
  assert.deepEqual(loadPlugins().names(), []);
  process.env.FLEET_PLUGINS_FILE = 'private/settings.json';
  assert.throws(loadPlugins, invalid);
});

test('rejects invalid endpoints, credentials, ambiguous scopes and unrecognized fields', () => {
  for (const baseUrl of ['http://localhost', 'http://127.1', 'http://2130706433', 'http://127.0.0.2',
    'http://127.0.0.1@evil.invalid', 'https://user:pass@host', 'https://host?key', 'https://host#fragment',
    'https://host\\other', 'file:///path', 'https://[broken']) {
    assert.throws(() => pluginsFromSettings({ plugins: [{ ...plugin, baseUrl }] }), invalid);
  }
  for (const override of [
    { token: '' }, { token: 'abc\nheader' }, { name: 'Bad' }, { name: 'a'.repeat(33) }, { actions: [] },
    { actions: [action, action] }, { actions: [{ ...action, name: '../write' }] }, { allowWrites: true },
    ...[[], [target, { ...target, id: 'other' }], [target, { ...target, alias: 'other' }],
      [{ ...target, generation: '' }], [{ ...target, id: '\u0000' }], [{ ...target, alias: 'two words' }],
      [{ ...target, allowFollowUp: true }], [{ id: 'x', alias: 'atlas' }]]
      .map(targets => ({ actions: [{ ...action, targets }] })),
  ]) assert.throws(() => pluginsFromSettings({ plugins: [{ ...plugin, ...override }] }), invalid);
  for (const input of [undefined, null, {}, { plugins: [plugin, plugin] }, { plugins: [], extra: {} }]) {
    assert.throws(() => pluginsFromSettings(input), invalid);
  }
  for (const baseUrl of ['http://[::1]:456', 'https://example.invalid/prefix/']) {
    assert.deepEqual(pluginsFromSettings({ plugins: [{ ...plugin, baseUrl }] }).names(), ['ci']);
  }
});

test('only a scoped query issues one authenticated GET and speech uses local aliases', async t => {
  let calls = 0;
  const registry = await fixture(t, (req, res) => {
    calls++;
    const url = new URL(req.url!, 'http://127.0.0.1');
    assert.equal(req.method, 'GET');
    assert.equal(url.pathname, '/api/v1/queries/status');
    assert.deepEqual([...url.searchParams], [['target', target.id]]);
    assert.equal(req.headers.authorization, 'Bearer fixture-only');
    assert.equal(req.headers['content-length'], undefined);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(reply));
  });
  assert.deepEqual(registry.names(), ['ci']);
  assert.equal(registry.describe('ci'), 'ci supports status for atlas.');
  assert.doesNotMatch(JSON.stringify(registry), /fixture-only|private|opaque/);
  assert.throws(() => registry.describe('other'), denied);
  await assert.rejects(registry.query('unknown', 'status', 'atlas'), denied);
  await assert.rejects(registry.query('ci', 'approve', 'atlas'), denied);
  await assert.rejects(registry.query('ci', 'status', target.id), denied);
  await assert.rejects(registry.query('ci', 'status', 'atlas send a command'), denied);
  assert.equal(calls, 0);
  assert.equal(await registry.query('ci', 'status', 'atlas'), 'atlas on ci is running.');
  assert.equal(calls, 1);
});

test('never follows a redirect, even to the same origin', async t => {
  let calls = 0;
  const registry = await fixture(t, (_, res) => {
    calls++;
    res.writeHead(307, { Location: '/another' }).end();
  });
  await assert.rejects(registry.query('ci', 'status', 'atlas'), denied);
  assert.equal(calls, 1);
});

test('rejects replacement, mismatched identity, arbitrary speech and invalid or oversized JSON', async t => {
  const responses = [
    ...[{ generation: 'replaced' }, { generation: undefined }, { target: 'atlas' }, { action: 'other' },
      { state: 'approve this' }, { state: ['healthy'] }, { summary: 'secret' }]
      .map(change => JSON.stringify({ ...reply, ...change })),
    '{private', ' '.repeat(8192) + JSON.stringify(reply),
  ];
  const registry = await fixture(t, (_, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write(responses.shift()!);
    res.end();
  });
  const count = responses.length;
  for (let i = 0; i < count; i++) await assert.rejects(registry.query('ci', 'status', 'atlas'), denied);
  assert.equal(responses.length, 0);
});

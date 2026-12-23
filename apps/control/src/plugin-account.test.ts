import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { handleTranscript, type ControlTransport } from '@fleet/voice/dist/commands';
import { createAccessVerifier } from './access';
import { ownerMarker } from './owner-marker';
import { migrate } from './database';
import { JobStore } from './jobs';
import { createApp } from './main';
import { VoiceRoom } from './voice-room';

const ownerId = 'owner-id';
const access = { issuer: 'https://example.cloudflareaccess.com', audience: 'fleet', owner: 'owner@example.invalid' };
const unavailable = 'That plugin request is unavailable.';

type PluginSummary = {
  name: string;
  actions: { name: string; targets: string[] }[];
  binding: string;
  linked: boolean;
};

async function provider(t: TestContext, name: string, state: 'running' | 'waiting') {
  const token = randomBytes(24).toString('hex');
  const target = 'private-id-for-' + name;
  const generation = 'private-generation-for-' + name;
  const fixture = { authorized: true, generation };
  const calls: string[] = [];
  const endpoint = '/v1/queries/status?target=' + target;
  const server = createServer((req, res) => {
    calls.push(req.method + ' ' + req.url);
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!fixture.authorized || req.headers.authorization !== 'Bearer ' + token) return reply(403, {});
    if (req.method !== 'GET' || req.url !== endpoint) return reply(404, {});
    return reply(200, { action: 'status', target, generation: fixture.generation, state });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  return {
    fixture, calls, endpoint,
    config: { name, baseUrl, token, actions: [{ name: 'status', targets: [{ alias: 'atlas', id: target, generation }] }] },
  };
}

test('signed owner links scope existing voice rooms and revocation takes effect without reconnecting', {
  skip: process.platform !== 'linux', timeout: 30000,
}, async t => {
  const work = await provider(t, 'work', 'running');
  const home = await provider(t, 'home', 'waiting');
  assert.notEqual(work.config.token, home.config.token);
  const dir = await mkdtemp(join(tmpdir(), 'fleet-plugin-account-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'plugins.json');
  await writeFile(file, JSON.stringify({ plugins: [work.config, home.config] }), { mode: 0o600, flag: 'wx' });
  const environment = {
    FLEET_PLUGINS_FILE: file, FLEET_PLUGIN_OWNER_SUB: ownerId, CF_ACCESS_TEAM: 'example', CF_ACCESS_OWNER: access.owner,
  };
  const previous = Object.keys(environment).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const { generateKeyPair, SignJWT } = await import('jose');
  const signing = await generateKeyPair('RS256');
  const verify = createAccessVerifier(access, async () => signing.publicKey);
  const signed = (subject: string, email = access.owner) => new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256' }).setIssuer(access.issuer).setAudience(access.audience)
    .setSubject(subject).setExpirationTime('5m').sign(signing.privateKey);
  const owner = await signed(ownerId);
  const other = await signed('other-subject-with-the-same-email');
  const wrongAccount = await signed(ownerId, 'other@example.invalid');
  const db = new PGlite();
  t.after(() => db.close());
  await migrate(sql => db.exec(sql));
  const captured: { transport?: ControlTransport } = {};
  const unexpected = async () => { throw Error('Plugin transcript fell back to a local action'); };
  const issue = t.mock.method(VoiceRoom.prototype, 'issue', async function (this: VoiceRoom) {
    captured.transport = { queue: unexpected, status: unexpected, steer: unexpected, ...this['pluginVoiceControls']() };
    return { url: 'wss://voice.example.invalid', expiresAt: Date.now() + 60000, token: 'fixture-only', readyProbe: true };
  });
  const { app, io } = await createApp(new JobStore(db), verify, 'disabled', undefined, undefined, db);
  try {
    await app.listen(0, '127.0.0.1');
    const origin = await app.getUrl();
    const request = (route: string, token?: string, body?: unknown) => fetch(origin + route, {
      method: body === undefined ? 'GET' : 'POST',
      signal: AbortSignal.timeout(5000),
      headers: {
        ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const plugins = '/api/plugins';
    const voice = '/api/voice/token';
    const account = '/api/account';
    assert.equal((await request('/health')).status, 200);
    assert.equal((await request('/login.html')).status, 401);
    assert.equal((await request('/login.html', wrongAccount)).status, 401);
    assert.equal((await request(account)).status, 401);
    assert.equal((await request(account, wrongAccount)).status, 401);
    assert.equal((await request(account, other)).status, 403);
    const accountResponse = await request(account, owner);
    assert.equal(accountResponse.status, 200);
    assert.match(accountResponse.headers.get('cache-control') ?? '', /\bno-store\b/);
    assert.deepEqual(await accountResponse.json(), { authenticated: true, email: access.owner, ownerMarker: ownerMarker(access.issuer,ownerId) });
    assert.equal((await request(plugins)).status, 401);
    assert.equal((await request(voice, undefined, {})).status, 401);
    assert.equal((await request(plugins, other)).status, 403);
    assert.equal((await request(voice, other, {})).status, 403);
    assert.equal(issue.mock.callCount(), 0);
    assert.equal(captured.transport, undefined);

    async function list(): Promise<PluginSummary[]> {
      const response = await request(plugins, owner);
      assert.equal(response.status, 200);
      const data = await response.json() as { plugins: PluginSummary[] };
      assert.deepEqual(Object.keys(data), ['plugins']);
      assert.deepEqual(data.plugins.map(({ name }) => name).sort(), ['home', 'work']);
      for (const entry of data.plugins) {
        assert.deepEqual(Object.keys(entry).sort(), ['actions', 'binding', 'linked', 'name']);
        assert.deepEqual(entry.actions, [{ name: 'status', targets: ['atlas'] }]);
        assert.match(entry.binding, /^[a-f0-9]{64}$/);
        assert.equal(typeof entry.linked, 'boolean');
      }
      return data.plugins;
    }

    const configured = await list();
    assert.ok(configured.every(plugin => !plugin.linked));
    const workBinding = configured.find(plugin => plugin.name === 'work')!.binding;
    const homeBinding = configured.find(plugin => plugin.name === 'home')!.binding;
    const mutate = (name: string, action: 'link' | 'unlink', binding: string, token = owner) =>
      request(plugins + '/' + name + '/' + action, token, { binding });
    assert.equal((await request(plugins + '/work/link', undefined, { binding: workBinding })).status, 401);
    assert.equal((await mutate('work', 'link', workBinding, other)).status, 403);
    assert.equal((await mutate('work', 'unlink', workBinding, other)).status, 403);
    const stale = workBinding === 'f'.repeat(64) ? '0'.repeat(64) : 'f'.repeat(64);
    assert.equal((await mutate('work', 'link', stale)).status, 409);
    assert.equal((await mutate('work', 'unlink', stale)).status, 409);

    const issued = await request(voice, owner, {});
    assert.equal(issued.status, 201);
    assert.equal(issue.mock.callCount(), 1);
    const transport = captured.transport;
    assert.ok(transport);
    const ask = (text: string) => handleTranscript(
      Buffer.from(JSON.stringify({ type: 'transcript', text })), transport);
    assert.equal(await ask('list plugins'), 'No plugins connected.');
    assert.equal(await ask('describe plugin work'), 'Unknown plugin.');
    assert.equal(await ask('ask work for status of atlas'), unavailable);
    assert.deepEqual([...work.calls, ...home.calls], []);

    async function changed(response: Response, linked: boolean) {
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), { linked });
    }
    await changed(await mutate('work', 'link', workBinding), true);
    await changed(await mutate('home', 'link', homeBinding), true);
    assert.ok((await list()).every(plugin => plugin.linked));
    const names = (await ask('list plugins')) ?? '';
    assert.match(names, /\bwork\b/);
    assert.match(names, /\bhome\b/);
    assert.match((await ask('describe plugin work')) ?? '', /status for atlas/);
    assert.equal(await ask('ask work for status of atlas'), 'atlas on work is running.');
    assert.equal(await ask('ask home for status of atlas'), 'atlas on home is waiting.');
    assert.deepEqual(work.calls, ['GET ' + work.endpoint]);
    assert.deepEqual(home.calls, ['GET ' + home.endpoint]);

    await changed(await mutate('work', 'unlink', workBinding), false);
    assert.equal((await list()).find(plugin => plugin.name === 'work')!.linked, false);
    assert.doesNotMatch((await ask('list plugins')) ?? '', /\bwork\b/);
    assert.equal(await ask('describe plugin work'), 'Unknown plugin.');
    assert.equal(await ask('ask work for status of atlas'), unavailable);
    assert.equal(await ask('ask home for status of atlas'), 'atlas on home is waiting.');
    assert.deepEqual(work.calls, ['GET ' + work.endpoint]);

    home.fixture.generation = home.config.actions[0].targets[0].generation + '-reassigned';
    assert.equal(await ask('ask home for status of atlas'), unavailable);
    home.fixture.generation = home.config.actions[0].targets[0].generation;
    home.fixture.authorized = false;
    assert.equal(await ask('ask home for status of atlas'), unavailable);
    assert.deepEqual(home.calls, Array(4).fill('GET ' + home.endpoint));

    await db.query('DELETE FROM identity.plugin_links WHERE issuer=$1 AND subject=$2 AND name=$3',
      [access.issuer, ownerId, 'home']);
    assert.ok((await list()).every(plugin => !plugin.linked));
    assert.equal(await ask('list plugins'), 'No plugins connected.');
    assert.equal(await ask('ask home for status of atlas'), unavailable);
    assert.deepEqual(home.calls, Array(4).fill('GET ' + home.endpoint));
    assert.equal(issue.mock.callCount(), 1);
  } finally {
    try { await io.close(); } finally { await app.close(); }
  }
});

test('account endpoint reports signed-out state in the no-Access development app', async t => {
  const env = ['FLEET_PLUGINS_FILE', 'CF_ACCESS_OWNER'];
  const saved = env.map(key => [key, process.env[key]] as const);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.FLEET_PLUGINS_FILE;
  // Even a configured owner email is not shown if the app has no verifier.
  process.env.CF_ACCESS_OWNER = access.owner;
  const { app, io } = await createApp();
  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch((await app.getUrl()) + '/api/account', { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /\bno-store\b/);
    assert.deepEqual(await response.json(), { authenticated: false });
  } finally {
    try { await io.close(); } finally { await app.close(); }
  }
});

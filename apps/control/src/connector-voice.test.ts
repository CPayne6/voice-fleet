import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdtemp, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSessionConnector, type ExternalSession, type SessionConnector } from '@fleet/core/dist/session-connector';
import { handleTranscript, type ControlTransport } from '@fleet/voice/dist/commands';
import type { JobStore } from './jobs';
import { createApp } from './main';
import { connectorsFromSettings } from './connectors';
import { VoiceRoom } from './voice-room';

const token = 'loopback-connector-fixture';
const payload = (text: string) => new TextEncoder().encode(JSON.stringify({ type:'transcript', text }));

async function loopbackConnector(rows: ExternalSession[], timeoutMs = 2000) {
  const calls: Array<[string, string?]> = [];
  const writes: Array<{sessionId: string; message: string; idempotencyKey: string | undefined}> = [];
  const progress = new Map<string, Pick<ExternalSession, 'state' | 'canFollowUp' | 'generation'>>();
  const fixture = { hangAfterWrite: false, denyList: false, denyProgress: false };
  const server = createServer(async (request, response) => {
    const json = (status: number, body: unknown) => {
      response.writeHead(status, {'Content-Type':'application/json'});
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== 'Bearer '+token) { json(401, {}); return; }
    const url = new URL(request.url!, 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/v1/sessions') {
      calls.push(['list']);
      if (fixture.denyList) { json(403, {}); return; }
      json(200, { sessions: rows });
    } else if (request.method === 'GET' && url.pathname === '/v1/sessions/progress') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      calls.push(['inspect', sessionId]);
      if (fixture.denyProgress) { json(403, {}); return; }
      const row = progress.get(sessionId) ?? rows.find(item => item.id === sessionId);
      if (!row) { json(404, {}); return; }
      json(200, { sessionId, state: row.state, canFollowUp: row.canFollowUp, generation: row.generation,
        summary:'private backend summary' });
    } else if (request.method === 'POST' && url.pathname === '/v1/sessions/follow-ups') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const { sessionId, message } = JSON.parse(body) as { sessionId: string; message: string };
      const idempotencyKey = request.headers['idempotency-key'];
      calls.push(['send', sessionId]);
      writes.push({sessionId, message, idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined});
      if (!fixture.hangAfterWrite) json(202, {sessionId, idempotencyKey, requestId:'private-backend-receipt'});
    } else json(404, {});
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  return {
    baseUrl,
    connector: new HttpSessionConnector({ baseUrl, token, timeoutMs }),
    calls, writes, progress, fixture,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

function voiceTranscript(connectors?: ReadonlyMap<string, SessionConnector>) {
  const localCalls: string[] = [];
  const local = async () => { localCalls.push('local'); throw Error('Unexpected local call'); };
  const voice = new VoiceRoom({ list: local, listSessions: local, steer: local } as unknown as JobStore,
    () => { localCalls.push('notify'); }, false, undefined, connectors);
  const transport: ControlTransport = {
    status: local, queue: local, steer: local, listSessions: local, sessionStatus: local, steerSession: local,
    ...voice['connectorVoiceControls'](),
  };
  return { localCalls, ask: (text: string) => handleTranscript(payload(text), transport) };
}

test('connector voice keeps identical names isolated on actual loopback transports', async () => {
  const cloud = await loopbackConnector([
    { id:'cloud private/opaque', name:'atlas', state:'running', canFollowUp:true },
    { id:'hidden', name:'private provider display text', state:'running', canFollowUp:true },
  ]);
  const lab = await loopbackConnector([{ id:'lab private/opaque', name:'atlas', state:'waiting', canFollowUp:true }]);
  try {
    const { ask, localCalls } = voiceTranscript(new Map([['cloud', cloud.connector], ['lab', lab.connector]]));
    assert.equal(await ask('list sessions on Cloud'), 'Sessions on cloud: atlas.');
    assert.equal(await ask('list sessions on lab'), 'Sessions on lab: atlas.');
    assert.equal(await ask('check session atlas on cloud'), 'Session atlas on cloud is running.');
    assert.equal(await ask('check session atlas on lab'), 'Session atlas on lab is waiting.');
    assert.equal(await ask('tell session atlas on lab to inspect the form'), 'Session atlas on lab is not running.');
    assert.equal(lab.writes.length, 0);

    cloud.calls.length = 0;
    assert.equal(await ask('tell session atlas on cloud to inspect the layout'), 'Instruction accepted for atlas on cloud.');
    assert.deepEqual(cloud.calls, [['list'], ['inspect', 'cloud private/opaque'], ['send', 'cloud private/opaque']]);
    assert.equal(cloud.writes[0].message, 'inspect the layout');
    assert.match(cloud.writes[0].idempotencyKey!, /^[a-f0-9-]{36}$/);
    assert.equal(lab.writes.length, 0);

    lab.progress.set('lab private/opaque', { state:'running', canFollowUp:true });
    assert.equal(await ask('tell session atlas on lab to inspect the other form'), 'Instruction accepted for atlas on lab.');
    assert.deepEqual(lab.calls.slice(-3), [['list'], ['inspect','lab private/opaque'], ['send','lab private/opaque']]);
    assert.equal(lab.writes[0].message, 'inspect the other form');
    assert.notEqual(lab.writes[0].idempotencyKey, cloud.writes[0].idempotencyKey);

    cloud.calls.length = 0;
    lab.calls.length = 0;
    assert.equal(await ask('tell session atlas on cloud to delete the repository'), 'This instruction cannot be sent as a connector follow-up.');
    assert.equal(await ask('tell session atlas on unknown to review'), 'Unknown connector.');
    assert.equal(await ask('tell session atlas on cloud or lab to review'), 'That command is not supported here.');
    assert.deepEqual(cloud.calls, []);
    assert.deepEqual(lab.calls, []);
    assert.deepEqual(localCalls, []);
    assert.equal(await voiceTranscript().ask('list sessions on cloud'), 'Unknown connector.');
  } finally {
    await Promise.all([cloud.close(),lab.close()]);
  }
});

test('two-provider voice reads stay bound to the pinned generation across reconnect and replacement', async t => {
  const original = 'opaque-original-generation';
  const replacement = 'opaque-replacement-generation';
  const id = 'shared-provider-id';
  const cloudRow: ExternalSession = { id, name:'provider-title', state:'running', canFollowUp:true, generation:original };
  const cloud = await loopbackConnector([cloudRow]);
  t.after(cloud.close);
  const lab = await loopbackConnector([{ id, name:'other-provider-title', state:'waiting', canFollowUp:false }]);
  t.after(lab.close);
  const settings = { connectors: [
    { name:'cloud', driver:'http', baseUrl:cloud.baseUrl, token,
      sessions:[{ id, alias:'atlas', allowFollowUp:true, expectedGeneration:original }] },
    { name:'lab', driver:'http', baseUrl:lab.baseUrl, token, sessions:[{ id, alias:'atlas' }] },
  ] };
  const connectors = connectorsFromSettings(settings);
  const scoped = connectors.get('cloud')!;
  assert.deepEqual(await scoped.listSessions(), [{ id, name:'atlas', state:'running', canFollowUp:true }]);
  assert.deepEqual(await scoped.inspectProgress(id),
    { sessionId:id, state:'running', canFollowUp:true, summary:'private backend summary' });
  const { ask, localCalls } = voiceTranscript(connectors);
  assert.equal(await ask('list sessions on cloud'), 'Sessions on cloud: atlas.');
  assert.equal(await ask('check session atlas on cloud'), 'Session atlas on cloud is running.');
  assert.equal(await ask('check session atlas on lab'), 'Session atlas on lab is waiting. Follow-ups are disabled.');

  // A previously listed original must not authorize progress for the replacement.
  cloud.progress.set(id, { state:'completed', canFollowUp:false, generation:replacement });
  assert.equal(await ask('check session atlas on cloud'), 'Could not check session atlas on cloud.');
  cloud.progress.set(id, { state:'running', canFollowUp:true });
  assert.equal(await ask('check session atlas on cloud'), 'Could not check session atlas on cloud.');
  cloud.progress.delete(id);
  cloud.fixture.denyProgress = true;
  assert.equal(await ask('check session atlas on cloud'), 'Could not check session atlas on cloud.');
  cloud.fixture.denyProgress = false;

  // Both a reassigned provider grant and an old adapter omitting the echo hide the pinned alias.
  cloudRow.generation = replacement;
  const reconnected = voiceTranscript(connectorsFromSettings(settings));
  assert.equal(await reconnected.ask('list sessions on cloud'), 'No unambiguous session names on cloud.');
  assert.equal(await reconnected.ask('check session atlas on cloud'), 'No session named atlas on cloud.');
  assert.equal(await reconnected.ask('tell session atlas on cloud to review'), 'No session named atlas on cloud.');
  delete cloudRow.generation;
  assert.equal(await reconnected.ask('list sessions on cloud'), 'No unambiguous session names on cloud.');
  cloud.fixture.denyList = true;
  assert.equal(await reconnected.ask('list sessions on cloud'), 'Could not list sessions on cloud.');
  assert.equal(await reconnected.ask('list sessions on lab'), 'Sessions on lab: atlas.');
  assert.equal(await reconnected.ask('check session atlas on lab'), 'Session atlas on lab is waiting. Follow-ups are disabled.');
  assert.deepEqual([...cloud.writes, ...lab.writes, ...localCalls, ...reconnected.localCalls], []);
});

test('pinned HTTP monitoring stays read-only even when the provider offers follow-ups', async t => {
  const generation = 'pinned-monitor-generation';
  const sessions = [
    { id:'opaque-a', alias:'atlas', expectedGeneration:generation },
    { id:'opaque-b', alias:'build', expectedGeneration:generation, allowFollowUp:false },
  ];
  const rows: ExternalSession[] = sessions.map(({ id }) => ({
    id, name:'provider-title', state:'running', generation, canFollowUp:true,
  }));
  const provider = await loopbackConnector(rows);
  t.after(provider.close);
  const connectors = connectorsFromSettings({ connectors: [
    { name:'cloud', driver:'http', baseUrl:provider.baseUrl, token, sessions },
  ] });
  const connector = connectors.get('cloud')!;
  const { ask, localCalls } = voiceTranscript(connectors);
  assert.equal(await ask('list sessions on cloud'), 'Sessions on cloud: atlas, build.');
  for (const { id, alias } of sessions) {
    assert.equal(await ask('check session '+alias+' on cloud'), 'Session '+alias+' on cloud is running. Follow-ups are disabled.');
    assert.equal(await ask('tell session '+alias+' on cloud to check the layout'), 'Follow-ups are disabled for '+alias+' on cloud.');
    const before = provider.calls.length;
    await assert.rejects(connector.sendFollowUp(id, { message:'Inspect the layout', idempotencyKey:'fixture-turn' }),
      { code:'denied' });
    assert.equal(provider.calls.length, before);
  }
  for (const row of rows) {
    provider.progress.set(row.id, { state:'completed', canFollowUp:true, generation:'other-generation' });
  }
  assert.equal(await ask('check session atlas on cloud'), 'Could not check session atlas on cloud.');
  provider.progress.set(rows[1].id, { state:'running', canFollowUp:true });
  assert.equal(await ask('check session build on cloud'), 'Could not check session build on cloud.');
  delete rows[0].generation;
  rows[1].generation = 'other-generation';
  assert.equal(await ask('list sessions on cloud'), 'No unambiguous session names on cloud.');
  assert.equal(await ask('check session atlas on cloud'), 'No session named atlas on cloud.');
  assert.equal(await ask('check session build on cloud'), 'No session named build on cloud.');
  assert.deepEqual(provider.writes, []);
  assert.deepEqual(localCalls, []);
});

test('app bootstrap wires private HTTP and read-only Unix connector configuration to authenticated transcripts',
  { skip: process.platform !== 'linux' }, async t => {
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'fleet-connector-boot-'));
    const config = join(dir, 'connectors.json');
    const socketPath = join(dir, 'snapshot.sock');
    let aoe: ReturnType<typeof createServer> | undefined;
    const previous = process.env.FLEET_CONNECTORS_FILE;
    t.after(async () => {
      if (previous === undefined) delete process.env.FLEET_CONNECTORS_FILE;
      else process.env.FLEET_CONNECTORS_FILE = previous;
      if (aoe?.listening) {
        const server = aoe;
        await new Promise<void>((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve());
          server.closeAllConnections();
        });
      }
      await rm(config, { force: true });
      await rm(socketPath, { force: true });
      await rmdir(dir);
    });

    const cloudId = 'cloud/opaque';
    const labId = 'lab/opaque';
    const aoeId = 'unix/opaque';
    const cloud = await loopbackConnector([
      { id: cloudId, name: 'cloud-provider-name', state: 'running', canFollowUp: true },
      { id: 'cloud-unscoped', name: 'unscoped', state: 'running', canFollowUp: true },
    ]);
    t.after(cloud.close);
    const lab = await loopbackConnector([
      { id: labId, name: 'lab-provider-name', state: 'running', canFollowUp: true },
    ]);
    t.after(lab.close);

    const socketCalls: Array<[string | undefined, string | undefined]> = [];
    aoe = createServer((req, res) => {
      socketCalls.push([req.method, req.url]);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'aoe-runtime-epoch': 'fixture',
        'aoe-runtime-revision': '1',
      });
      res.end(JSON.stringify({ sessions: [
        { id: aoeId, status: 'Running', title: 'private title', plan_summary: { completed: 1, total: 3 } },
        { id: 'unix-unscoped', status: 'Idle' },
      ] }));
    });
    aoe.listen(socketPath);
    await once(aoe, 'listening');
    await chmod(socketPath, 0o600);

    const settings = { connectors: [
      { name: 'cloud', driver: 'http', baseUrl: cloud.baseUrl, token, sessions: [{ id: cloudId, alias: 'atlas', allowFollowUp: true }] },
      { name: 'lab', driver: 'http', baseUrl: lab.baseUrl, token, sessions: [{ id: labId, alias: 'atlas' }] },
      { name: 'local', driver: 'aoe', socketPath, sessions: [{ id: aoeId, alias: 'atlas' }] },
    ] };
    await writeFile(config, JSON.stringify(settings), { mode: 0o600, flag: 'wx' });
    process.env.FLEET_CONNECTORS_FILE = config;
    const captured: { transport?: ControlTransport } = {};
    const unexpected = async () => { throw new Error('Connector transcript fell back to a local action'); };
    t.mock.method(VoiceRoom.prototype, 'issue', async function (this: VoiceRoom) {
      captured.transport = { status: unexpected, queue: unexpected, ...this['connectorVoiceControls']() };
      return { url: 'wss://voice.example.invalid', expiresAt: 0, token: 'fixture-token', readyProbe: true };
    });
    const assertion = 'fixture.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url') + '.unused';
    const store = { failExpired: async () => 0 } as unknown as JobStore;
    const { app, io } = await createApp(store, async value => {
      assert.equal(value, assertion);
      return 'fixture@example.invalid';
    });
    try {
      await app.listen(0, '127.0.0.1');
      const url = (await app.getUrl()) + '/api/voice/token';
      const issue = (token?: string) => fetch(url, {
        method: 'POST', body: '{}', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}) },
      });
      assert.equal((await issue()).status, 401);
      assert.equal(captured.transport, undefined);
      assert.equal((await issue(assertion)).status, 201);
      const transport = captured.transport;
      assert.ok(transport);
      const ask = (phrase: string) => handleTranscript(payload(phrase), transport);
      assert.equal(await ask('list sessions on cloud'), 'Sessions on cloud: atlas.');
      assert.equal(await ask('list sessions on lab'), 'Sessions on lab: atlas.');
      assert.equal(await ask('list sessions on local'), 'Sessions on local: atlas.');
      assert.equal(await ask('check session atlas on cloud'), 'Session atlas on cloud is running.');
      assert.equal(await ask('check session atlas on lab'), 'Session atlas on lab is running. Follow-ups are disabled.');
      assert.equal(await ask('check session atlas on local'), 'Session atlas on local is running. Follow-ups are disabled.');
      assert.equal(await ask('tell session atlas on local to inspect the layout'), 'Follow-ups are disabled for atlas on local.');
      assert.equal(await ask('tell session atlas on lab to inspect the layout'), 'Follow-ups are disabled for atlas on lab.');
      assert.equal(await ask('tell session atlas on cloud to inspect the layout'), 'Instruction accepted for atlas on cloud.');
      assert.equal(lab.writes.length, 0);
      assert.equal(cloud.writes.length, 1);
      assert.equal(cloud.writes[0].sessionId, cloudId);
      assert.equal(cloud.writes[0].message, 'inspect the layout');
      assert.match(cloud.writes[0].idempotencyKey!, /^[a-f0-9-]{36}$/);
      assert.equal(socketCalls.length, 4);
      assert.ok(socketCalls.every(([method, path]) => method === 'GET' && path === '/api/sessions?state=live'));
      const invalid = { connectors: [{ ...settings.connectors[2], sessions: [{ id: aoeId, alias: 'atlas', allowFollowUp: false }] }] };
      await writeFile(config, JSON.stringify(invalid));
      await assert.rejects(createApp(store), { code: 'invalid-config' });
    } finally {
      try { await io.close(); } finally { await app.close(); }
    }
  });

test('connector voice rejects ambiguous and denied sessions and never retries an unconfirmed write', async () => {
  const cloud = await loopbackConnector([
    { id:'duplicate-a', name:'duplicate', state:'running', canFollowUp:true },
    { id:'duplicate-b', name:'duplicate', state:'running', canFollowUp:true },
    { id:'readonly', name:'read-only', state:'running', canFollowUp:false },
    { id:'stale', name:'stale', state:'running', canFollowUp:true },
    { id:'timeout', name:'timeout', state:'running', canFollowUp:true },
  ], 700);
  try {
    const { ask, localCalls } = voiceTranscript(new Map([['cloud', cloud.connector]]));
    assert.equal(await ask('list sessions on cloud'), 'Sessions on cloud: read-only, stale, timeout.');
    assert.equal(await ask('check session duplicate on cloud'), 'Session name duplicate is ambiguous on cloud.');
    assert.equal(await ask('tell session duplicate on cloud to review'), 'Session name duplicate is ambiguous on cloud.');
    assert.equal(await ask('tell session time on cloud to review'), 'No session named time on cloud.');
    assert.equal(await ask('check session read-only on cloud'), 'Session read-only on cloud is running. Follow-ups are disabled.');
    assert.equal(await ask('tell session read-only on cloud to review'), 'Follow-ups are disabled for read-only on cloud.');
    cloud.progress.set('stale', { state:'running', canFollowUp:false });
    assert.equal(await ask('tell session stale on cloud to review'), 'Follow-ups are disabled for stale on cloud.');
    cloud.progress.set('stale', { state:'completed', canFollowUp:true });
    assert.equal(await ask('tell session stale on cloud to review'), 'Session stale on cloud is not running.');
    assert.ok(!cloud.calls.some(([method, id]) => method === 'inspect' && id?.startsWith('duplicate')));
    assert.equal(cloud.writes.length, 0);

    cloud.calls.length = 0;
    cloud.fixture.hangAfterWrite = true;
    assert.equal(await ask('tell session timeout on cloud to review'),
      'Delivery could not be confirmed. Check session timeout on cloud before sending again.');
    assert.deepEqual(cloud.calls, [['list'], ['inspect','timeout'], ['send','timeout']]);
    assert.equal(cloud.writes.length, 1);
    assert.deepEqual(localCalls, []);
  } finally {
    await cloud.close();
  }
});

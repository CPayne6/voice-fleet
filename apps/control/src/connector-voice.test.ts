import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpSessionConnector, type ExternalSession, type SessionConnector } from '@fleet/core/dist/session-connector';
import { handleTranscript, type ControlTransport } from '@fleet/voice/dist/commands';
import type { JobStore } from './jobs';
import { VoiceRoom } from './voice-room';

const token = 'loopback-connector-fixture';
const payload = (text: string) => new TextEncoder().encode(JSON.stringify({ type:'transcript', text }));

async function loopbackConnector(rows: ExternalSession[], timeoutMs = 2000) {
  const calls: Array<[string, string?]> = [];
  const writes: Array<{sessionId: string; message: string; idempotencyKey: string | undefined}> = [];
  const progress = new Map<string, Pick<ExternalSession, 'state' | 'canFollowUp'>>();
  const fixture = { hangAfterWrite: false };
  const server = createServer(async (request, response) => {
    const json = (status: number, body: unknown) => {
      response.writeHead(status, {'Content-Type':'application/json'});
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== 'Bearer '+token) { json(401, {}); return; }
    const url = new URL(request.url!, 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/v1/sessions') {
      calls.push(['list']);
      json(200, { sessions: rows });
    } else if (request.method === 'GET' && url.pathname === '/v1/sessions/progress') {
      const sessionId = url.searchParams.get('sessionId') ?? '';
      calls.push(['inspect', sessionId]);
      const row = progress.get(sessionId) ?? rows.find(item => item.id === sessionId);
      if (!row) { json(404, {}); return; }
      json(200, { sessionId, state: row.state, canFollowUp: row.canFollowUp, summary:'private backend summary' });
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
  return {
    connector: new HttpSessionConnector({
      baseUrl: 'http://127.0.0.1:'+(server.address() as AddressInfo).port, token, timeoutMs,
    }),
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

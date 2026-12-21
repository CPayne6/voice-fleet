import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { AoeSessionConnector } from './aoe-connector';
import { SessionConnectorError } from './session-connector';

const socketPath = '/private/daemon/api.sock';
const id = 'opaque/../é?#';
const sessions = [{ id, alias: 'alpha' }, { id: 'B', alias: 'beta' }];
const headers = {
  'content-type': 'application/json; charset=utf-8',
  'aoe-runtime-epoch': 'fixture',
  'aoe-runtime-revision': '99300345678567891',
};

function fails(code: SessionConnectorError['code']) {
  return (err: unknown) => {
    assert.ok(err instanceof SessionConnectorError);
    assert.equal(err.code, code);
    assert.doesNotMatch(err.stack ?? '', /private|sensitive/);
    return true;
  };
}

function mockSnapshot(t: TestContext) {
  const fixture = { uid: 1001, mode: 0o600, status: 200, headers: { ...headers }, body: '', calls: 0 };
  t.mock.method(os, 'userInfo', () => ({ uid: 1001 }));
  t.mock.method(fs, 'realpath', () => '/private/daemon');
  t.mock.method(fs, 'lstat', (path: string) => path === socketPath
    ? { uid: fixture.uid, mode: fixture.mode, isSocket: () => true }
    : { uid: 1001, mode: 0o700, isDirectory: () => true });
  t.mock.method(http, 'get', (options: http.RequestOptions, resolve: (response: Readable) => void) => {
    fixture.calls++;
    assert.equal(options.socketPath, socketPath);
    assert.equal(options.path, '/api/sessions?state=live');
    assert.equal(options.agent, false);
    resolve(Object.assign(Readable.from([Buffer.from(fixture.body)]), { headers: fixture.headers, statusCode: fixture.status }));
    return new EventEmitter();
  });
  return fixture;
}

test('only exact IDs are visible and plan counters never expose arbitrary upstream text', async t => {
  const fixture = mockSnapshot(t);
  const connector = new AoeSessionConnector({ socketPath, sessions });
  const row = { title: 'duplicate', project_path: '/sensitive', last_error: 'sensitive', status: 'Running' };
  fixture.body = JSON.stringify({ sessions: [
    { ...row, id: 'B', status: 'Idle' },
    { ...row, id: 'alpha' },
    { ...row, id, plan_summary: { completed: 1, total: 3, current_step_title: 'sensitive' } },
  ] });
  assert.deepEqual(await connector.listSessions(), [
    { id, name: 'alpha', state: 'running', canFollowUp: false },
    { id: 'B', name: 'beta', state: 'idle', canFollowUp: false },
  ]);
  assert.deepEqual(await connector.inspectProgress(id), {
    sessionId: id, state: 'running', canFollowUp: false, summary: '1 of 3 plan steps complete.',
  });
  await assert.rejects(connector.inspectProgress('alpha'), fails('not-found'));
  await assert.rejects(connector.sendFollowUp(id, { message: 'test', idempotencyKey: 'one' }), fails('denied'));
  assert.equal(fixture.calls, 2);
  for (const flags of [{ ignored_at: 'now' }, { archived_at: 'now' }, { trashed_at: 'now' }, { status: 'Stopped' }]) {
    fixture.body = JSON.stringify({ sessions: [{ ...row, id, ...flags }] });
    await assert.rejects(connector.inspectProgress(id), fails('not-found'));
  }
  fixture.body = JSON.stringify({ sessions: [{ id, status: 'Error' }, { id: 'B', status: 'Waiting' }] });
  assert.deepEqual((await connector.listSessions()).map(row => row.state), ['failed', 'waiting']);
});

test('invalid config, untrusted socket metadata, cancellation and upstream errors fail closed', async t => {
  const fixture = mockSnapshot(t);
  for (const bad of [
    { socketPath: 'http://example.invalid' }, { socketPath: '/tmp/../socket' }, { timeoutMs: 0 },
    { sessions: [] }, { sessions: [sessions[0], { id: 'B', alias: 'ALPHA' }] },
    { sessions: [sessions[0], { id, alias: 'other' }] }, { sessions: [{ id, alias: 'not a name' }] },
  ]) assert.throws(() => new AoeSessionConnector({ socketPath, sessions, ...bad }), fails('invalid-config'));
  const connector = new AoeSessionConnector({ socketPath, sessions });
  await assert.rejects(connector.listSessions({ signal: AbortSignal.abort() }), fails('aborted'));
  fixture.uid = 1234;
  await assert.rejects(connector.listSessions(), fails('denied'));
  fixture.uid = 1001;
  fixture.mode = 0o666;
  await assert.rejects(connector.listSessions(), fails('denied'));
  assert.equal(fixture.calls, 0);
  fixture.mode = 0o600;
  fixture.body = 'sensitive';
  fixture.status = 403;
  await assert.rejects(connector.listSessions(), fails('denied'));
  fixture.status = 302;
  await assert.rejects(connector.listSessions(), fails('unavailable'));
  fixture.status = 200;
  for (const body of ['sensitive', '[]', ' '.repeat(4 * 1024 * 1024 + 1), JSON.stringify({ sessions: [
    { id, status: 'Idle' }, { id, status: 'Running' },
  ] }), JSON.stringify({ sessions: [{ id, status: 'Idle', plan_summary: { completed: 4, total: 2 } }] })]) {
    fixture.body = body;
    await assert.rejects(connector.listSessions(), fails('invalid-response'));
  }
  fixture.body = '{"sessions":[]}';
  fixture.headers['aoe-runtime-revision'] = '';
  await assert.rejects(connector.listSessions(), fails('invalid-response'));
});

test('private Unix socket GET, timeout, abort and disconnect', { skip: process.platform === 'win32' }, async () => {
  const dir = await fs.mkdtemp(join(await fs.realpath(os.tmpdir()), 'fleet-aoe-'));
  const path = join(dir, 'api.sock');
  let mode = 'ok';
  const server = http.createServer((request, response) => {
    assert.equal(request.method, 'GET');
    assert.equal(request.url, '/api/sessions?state=live');
    assert.equal(request.headers.authorization, undefined);
    if (mode === 'disconnect') return request.destroy();
    response.writeHead(200, headers);
    if (mode === 'ok') response.end('{"sessions":[]}');
    else response.write('{');
  });
  try {
    server.listen(path);
    await once(server, 'listening');
    await fs.chmod(path, 0o600);
    const connector = new AoeSessionConnector({ socketPath: path, sessions, timeoutMs: 500 });
    assert.deepEqual(await connector.listSessions(), []);
    mode = 'disconnect';
    await assert.rejects(connector.listSessions(), fails('unavailable'));
    mode = 'stall';
    await assert.rejects(connector.listSessions({ signal: AbortSignal.timeout(100) }), fails('aborted'));
    await assert.rejects(connector.listSessions(), fails('timeout'));
  } finally {
    server.closeAllConnections();
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

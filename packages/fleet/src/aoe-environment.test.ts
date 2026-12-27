import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import { Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { AoeEnvironment } from './aoe-environment';

const config = {
  socketPath: '/private/daemon/api.sock', stateDirectory: '/private/ledger', profile: 'test',
  projects: [{ name: 'atlas', path: '/private/atlas', tool: 'codex' }],
  allowProvision: true,
};
const session = {
  id: 'aoe-1', profile: 'test', title: 'session', tool: 'codex', project_path: '/private/atlas',
  lifecycle_generation: 2, created_at: '2026-12-12T13:00:00Z', acp_session_id: 'inner',
  status: 'Idle', acp_worker_state: 'running', view: 'structured', dormant: false, yolo_mode: false,
};
const request = { name: 'new', project: 'atlas', idempotencyKey: 'request-1' };

function daemon(t: TestContext) {
  const ledger = new Set<string>();
  const fixture = {
    sessions: [{ ...session }] as Record<string, unknown>[], posts: [] as { path: string; body: Record<string, unknown> }[],
    epoch: 'epoch', mode: 0o700, status: 201,
  };
  t.mock.method(os, 'userInfo', () => ({ uid: 1000 }));
  t.mock.method(fs, 'realpath', (path: string) => path);
  t.mock.method(fs, 'lstat', (path: string) => path === config.socketPath
    ? { uid: 1000, mode: 0o600, isSocket: () => true }
    : { uid: 1000, mode: path === config.stateDirectory ? fixture.mode : 0o700, isDirectory: () => true });
  t.mock.method(fs, 'open', (path: string, flags: string, mode: number) => {
    assert.match(path, /^\/private\/ledger\/[a-f0-9]{64}$/);
    assert.equal(flags, 'wx');
    assert.equal(mode, 0o600);
    if (ledger.has(path)) throw Object.assign(new Error(), { code: 'EEXIST' });
    ledger.add(path);
    return { close() {} };
  });
  const response = (data: unknown, statusCode: number) => Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), {
    statusCode, headers: { 'content-type': 'application/json', 'aoe-runtime-epoch': fixture.epoch, 'aoe-runtime-revision': '10' },
  });
  t.mock.method(http, 'get', (options: http.RequestOptions, resolve: (response: Readable) => void) => {
    assert.equal(options.path, '/api/sessions?state=live');
    resolve(response({ sessions: fixture.sessions }, 200));
    return new EventEmitter();
  });
  t.mock.method(http, 'request', (options: http.RequestOptions, resolve: (response: Readable) => void) =>
    Object.assign(new EventEmitter(), { end(payload: string) {
      assert.equal(options.socketPath, config.socketPath);
      assert.equal(options.method, 'POST');
      const body = JSON.parse(payload);
      fixture.posts.push({ path: options.path!, body });
      assert.equal(options.path, '/api/sessions');
      resolve(response({ ...session, id: 'aoe-2', idempotency_key: body.idempotency_key, title: body.title }, fixture.status));
    } }));
  return fixture;
}

test('provisioning creates only an empty structured environment on the approved project', async t => {
  const fixture = daemon(t);
  const env = new AoeEnvironment(config);
  assert.deepEqual(env.capabilities, { projects:['atlas'], canProvision:true, canStart:false, canFollowUp:false });
  await assert.rejects(env.provisionSession({ ...request, project: 'elsewhere' }), { code: 'denied' });
  await assert.rejects(env.provisionSession({ ...request, name: 'session' }), { code: 'conflict' });
  for (const extra of [{ message:'instruction' }, { initial_prompt:'instruction' }, { tool:'other' }]) {
    await assert.rejects(env.provisionSession({ ...request, ...extra }), { code:'invalid-request' });
  }
  const receipt = await env.provisionSession(request);
  assert.equal(receipt.sessionId, 'aoe-2');
  assert.deepEqual(fixture.posts, [{ path: '/api/sessions', body: {
    title: request.name, title_typed: true, profile: config.profile, path: session.project_path, view: 'structured',
    tool: session.tool, agent_name: session.tool, idempotency_key: receipt.requestId,
  } }]);
  await assert.rejects(new AoeEnvironment(config).provisionSession(request), { code: 'conflict' });
  assert.equal(fixture.posts.length, 1);
});

test('a manager can never discover, inspect or prompt agents', async t => {
  const fixture = daemon(t);
  const env = new AoeEnvironment(config);
  await assert.rejects(env.listSessions(), {code:'denied'});
  await assert.rejects(env.inspectProgress(session.id), {code:'denied'});
  await assert.rejects(env.sendFollowUp(session.id, { message:'instruction',idempotencyKey:'key' }), {code:'denied'});
  assert.equal(fixture.posts.length, 0);
});

test('uncertain provisioning stays reserved across a reconnect', async t => {
  const fixture = daemon(t);
  fixture.status = 503;
  await assert.rejects(new AoeEnvironment(config).provisionSession(request), { code:'unavailable' });
  await assert.rejects(new AoeEnvironment(config).provisionSession(request), { code:'conflict' });
  assert.equal(fixture.posts.length, 1);
});

test('fail closed on defaults, bad configuration, insecure marker directory and cancellation', async t => {
  const fixture = daemon(t);
  assert.throws(() => new AoeEnvironment({ ...config, projects: [...config.projects, ...config.projects] }));
  const env = new AoeEnvironment({ ...config, allowProvision: undefined });
  await assert.rejects(env.provisionSession(request), { code: 'denied' });
  fixture.mode = 0o755;
  await assert.rejects(new AoeEnvironment(config).provisionSession(request), { code: 'denied' });
  await assert.rejects(new AoeEnvironment(config).provisionSession(request, { signal: AbortSignal.abort() }), { code: 'aborted' });
  assert.equal(fixture.posts.length, 0);
});

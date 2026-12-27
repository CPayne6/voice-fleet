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
  allowStart: true, allowFollowUp: true,
};
const session = {
  id: 'aoe-1', profile: 'test', title: 'session', tool: 'codex', project_path: '/private/atlas',
  lifecycle_generation: 2, created_at: '2026-12-12T13:00:00Z', acp_session_id: 'inner',
  status: 'Idle', acp_worker_state: 'running', view: 'structured', dormant: false, yolo_mode: false,
};
const request = { name: 'new', project: 'atlas', message: 'review components', idempotencyKey: 'request-1' };

function daemon(t: TestContext) {
  const ledger = new Set<string>();
  const fixture = {
    sessions: [{ ...session }] as Record<string, unknown>[], posts: [] as { path: string; body: Record<string, unknown> }[],
    epoch: 'epoch', mode: 0o700, onSend: () => {}, status: 202,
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
      if (options.path === '/api/sessions') {
        resolve(response({ ...session, id: 'aoe-2', idempotency_key: body.idempotency_key, title: body.title }, 201));
      } else {
        fixture.onSend();
        resolve(response({ disposition: 'sent' }, fixture.status));
      }
    } }));
  return fixture;
}

test('only configured local structured sessions are visible, including plan progress', async t => {
  const fixture = daemon(t);
  const env = new AoeEnvironment(config);
  fixture.sessions[0].plan_summary = { completed: 1, total: 2 };
  for (const variant of [{ ignored_at: 'now' }, { project_path: '/private/other' }, { tool: 'claude' },
    { remote_owner: 'outside' }, { profile: 'other' }, { yolo_mode: true }, { view: 'terminal' }]) {
    fixture.sessions.push({ ...session, id: 'other-' + fixture.sessions.length, ...variant });
  }
  const rows = await env.listSessions();
  assert.deepEqual(rows.map(row => row.id), [session.id]);
  const progress = await env.inspectProgress(session.id);
  assert.equal(progress.generation, rows[0].generation);
  assert.equal(progress.summary, '1 of 2 plan steps complete.');
  assert.equal(progress.canFollowUp, true);
  assert.doesNotMatch(JSON.stringify(rows), /private|inner/);
  await assert.rejects(env.inspectProgress('other-1'), { code: 'not-found' });
});

test('start only uses allowlisted settings and a stable, single-use creation key', async t => {
  const fixture = daemon(t);
  const env = new AoeEnvironment(config);
  await assert.rejects(env.startSession({ ...request, project: 'elsewhere' }), { code: 'denied' });
  await assert.rejects(env.startSession({ ...request, name: 'session' }), { code: 'conflict' });
  await assert.rejects(env.startSession({ ...request, message: '/approve' }), { code: 'denied' });
  const receipt = await env.startSession(request);
  assert.equal(receipt.sessionId, 'aoe-2');
  assert.deepEqual(fixture.posts, [{ path: '/api/sessions', body: {
    title: request.name, title_typed: true, profile: config.profile, path: session.project_path, view: 'structured',
    tool: session.tool, initial_prompt: request.message, idempotency_key: receipt.requestId,
  } }]);
  await assert.rejects(new AoeEnvironment(config).startSession(request), { code: 'conflict' });
  assert.equal(fixture.posts.length, 1);
});

test('one selected ACP worker, no revival, reject duplicate and uncertain deliveries', async t => {
  const fixture = daemon(t);
  fixture.sessions.push({ ...session, id: 'aoe-2', title: 'other' });
  const env = new AoeEnvironment(config);
  const [row] = await env.listSessions();
  const command = { ...request, expectedGeneration: row.generation };
  const result = await env.sendFollowUp(row.id, command);
  assert.deepEqual(fixture.posts, [{ path: '/api/sessions/aoe-1/acp/prompt',
    body: { text: request.message, prompt_id: result.requestId, no_revive: true } }]);
  await assert.rejects(new AoeEnvironment(config).sendFollowUp(row.id, command), { code: 'conflict' });
  fixture.status = 503;
  const lost = { ...command, idempotencyKey: 'lost' };
  await assert.rejects(env.sendFollowUp(row.id, lost), { code: 'unavailable' });
  await assert.rejects(env.sendFollowUp(row.id, lost), { code: 'conflict' });
  assert.equal(fixture.posts.length, 2);
});

test('reject stale, paused, owner-only, or replaced conversations', async t => {
  const fixture = daemon(t);
  const env = new AoeEnvironment(config);
  const [row] = await env.listSessions();
  const command = { ...request, expectedGeneration: row.generation };
  for (const variant of [{ lifecycle_generation: 3 }, { acp_session_id: 'replacement' },
    { dormant: true }, { status: 'Waiting' }, { pending_approvals: [{}] }, { acp_worker_state: 'absent' }]) {
    fixture.sessions[0] = { ...session, ...variant };
    await assert.rejects(env.sendFollowUp(row.id, command));
  }
  fixture.sessions[0] = { ...session };
  fixture.epoch = 'restarted';
  await assert.rejects(env.sendFollowUp(row.id, command), { code: 'conflict' });
  assert.equal(fixture.posts.length, 0);
  fixture.epoch = 'epoch';
  fixture.onSend = () => { fixture.sessions[0].acp_session_id = 'changed'; };
  await assert.rejects(env.sendFollowUp(row.id, command), { code: 'conflict' });
  assert.equal(fixture.posts.length, 1);
});

test('fail closed on defaults, bad configuration, insecure marker directory and cancellation', async t => {
  const fixture = daemon(t);
  assert.throws(() => new AoeEnvironment({ ...config, projects: [...config.projects, ...config.projects] }));
  const env = new AoeEnvironment({ ...config, allowStart: undefined, allowFollowUp: undefined });
  const [row] = await env.listSessions();
  assert.equal(row.canFollowUp, false);
  await assert.rejects(env.startSession(request), { code: 'denied' });
  await assert.rejects(env.sendFollowUp(row.id, { ...request, expectedGeneration: row.generation }), { code: 'denied' });
  fixture.mode = 0o755;
  await assert.rejects(new AoeEnvironment(config).startSession(request), { code: 'denied' });
  await assert.rejects(env.listSessions({ signal: AbortSignal.abort() }), { code: 'aborted' });
  assert.equal(fixture.posts.length, 0);
});

import assert from 'node:assert/strict';
import { createServer, type RequestListener, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import test, { type TestContext } from 'node:test';
import { HttpSessionConnector, SessionConnectorError } from './session-connector';

const token = 'fixture-only.token';
const opaqueId = '../agent/ café+?#%';
const settings = { token };

async function serve(t: TestContext, handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

function json(response: ServerResponse, status: number, payload: unknown) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function errorCode(code: SessionConnectorError['code'], status?: number) {
  return (error: unknown) => {
    assert.ok(error instanceof SessionConnectorError);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.doesNotMatch(inspect(error), /fixture-only|sensitive backend text|example\.invalid/);
    return true;
  };
}

test('lists, inspects and follows up on the exact opaque session using bearer auth and an idempotency key', async t => {
  const sessions = [
    { id: opaqueId, name: 'workspace', state: 'running', canFollowUp: true },
    { id: 'read-only', name: 'terminal', state: 'idle', canFollowUp: false },
  ];
  const progress = { sessionId: opaqueId, state: 'running', canFollowUp: true, summary: 'Running tests' };
  const submissions = new Map<string, { sessionId: string; message: string; requestId: string }>();
  const attempts: Array<{ id: string; message: string; key: string }> = [];
  const origin = await serve(t, (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (request.headers.authorization !== 'Bearer ' + token) {
      json(response, 401, {});
    } else if (request.method === 'GET' && url.pathname === '/connector/v1/sessions') {
      json(response, 200, { sessions });
    } else if (request.method === 'GET' && url.pathname === '/connector/v1/sessions/progress') {
      if (url.searchParams.get('sessionId') === opaqueId) json(response, 200, progress);
      else json(response, 404, {});
    } else if (request.method === 'POST' && url.pathname === '/connector/v1/sessions/follow-ups') {
      let input = '';
      request.setEncoding('utf8');
      request.on('data', chunk => { input += chunk; });
      request.on('end', () => {
        const key = request.headers['idempotency-key'];
        const { sessionId, message } = JSON.parse(input);
        if (sessionId !== opaqueId || typeof key !== 'string') { json(response, 403, {}); return; }
        attempts.push({ id: sessionId, message, key });
        const previous = submissions.get(key);
        if (previous && (previous.sessionId !== sessionId || previous.message !== message)) {
          json(response, 409, {});
          return;
        }
        const submission = previous ?? { sessionId, message, requestId: 'accepted/1' };
        submissions.set(key, submission);
        json(response, 202, { sessionId, idempotencyKey: key, requestId: submission.requestId });
      });
    } else {
      json(response, 404, {});
    }
  });
  const connector = new HttpSessionConnector({ ...settings, baseUrl: origin + '/connector' });
  assert.doesNotMatch(inspect(connector), /fixture-only/);
  assert.deepEqual(await connector.listSessions(), sessions);
  assert.deepEqual(await connector.inspectProgress(opaqueId), progress);
  await assert.rejects(connector.inspectProgress('workspace'), errorCode('not-found', 404));
  const followUp = { message: 'Check the test output\nKeep the current workspace', idempotencyKey: 'request-1' };
  const receipt = await connector.sendFollowUp(opaqueId, followUp);
  assert.deepEqual(receipt, { sessionId: opaqueId, idempotencyKey: 'request-1', requestId: 'accepted/1' });
  assert.deepEqual(await connector.sendFollowUp(opaqueId, followUp), receipt);
  assert.equal(submissions.size, 1);
  assert.deepEqual(attempts.slice(0, 2), Array.from({ length: 2 }, () => ({
    id: opaqueId, message: followUp.message, key: followUp.idempotencyKey,
  })));
  await assert.rejects(connector.sendFollowUp(opaqueId, { ...followUp, message: 'Changed message' }), errorCode('conflict', 409));
  await assert.rejects(connector.sendFollowUp('read-only', followUp), errorCode('denied', 403));
});

test('rejects malformed responses and mismatched progress or receipt bindings', async t => {
  let payload: unknown;
  let status = 200;
  const baseUrl = await serve(t, (_, response) => json(response, status, payload));
  const connector = new HttpSessionConnector({ ...settings, baseUrl });

  payload = { sessions: [{ id: 'a', name: 'strange', state: 'unknown', canFollowUp: true }] };
  await assert.rejects(connector.listSessions(), errorCode('invalid-response'));
  const row = { id: 'a', name: 'same', state: 'idle', canFollowUp: true };
  payload = { sessions: [row, row] };
  await assert.rejects(connector.listSessions(), errorCode('invalid-response'));
  payload = { sessionId: 'b', state: 'idle', canFollowUp: true };
  await assert.rejects(connector.inspectProgress('a'), errorCode('invalid-response'));

  const followUp = { message: 'Keep checking', idempotencyKey: 'request-1' };
  status = 202;
  payload = { sessionId: 'a', idempotencyKey: 'different-key', requestId: 'accepted' };
  await assert.rejects(connector.sendFollowUp('a', followUp), errorCode('invalid-response'));
  payload = { sessionId: 'b', idempotencyKey: 'request-1', requestId: 'accepted' };
  await assert.rejects(connector.sendFollowUp('a', followUp), errorCode('invalid-response'));
  status = 200;
  payload = { sessionId: 'a', idempotencyKey: 'request-1', requestId: 'accepted' };
  await assert.rejects(connector.sendFollowUp('a', followUp), errorCode('invalid-response', 200));
});

test('refuses redirects and hides authentication failures and malformed body contents', async t => {
  let redirected = false;
  const baseUrl = await serve(t, (request, response) => {
    switch (request.url) {
      case '/redirect/v1/sessions':
        response.writeHead(307, { Location: '/target' }).end();
        break;
      case '/target':
        redirected = true;
        response.end();
        break;
      case '/denied/v1/sessions':
        json(response, 401, { detail: 'sensitive backend text fixture-only.token' });
        break;
      default:
        response.writeHead(200, { 'content-type': 'application/json' }).end('sensitive backend text');
    }
  });
  const connect = (prefix: string) => new HttpSessionConnector({ ...settings, baseUrl: baseUrl + prefix });
  await assert.rejects(connect('/redirect').listSessions(), errorCode('unavailable'));
  assert.equal(redirected, false);
  await assert.rejects(connect('/denied').listSessions(), errorCode('denied', 401));
  await assert.rejects(connect('/bad-json').listSessions(), errorCode('invalid-response'));
});

test('bounds streaming JSON and times out during a stalled body', async t => {
  const baseUrl = await serve(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{"sessions":[');
    if (request.url?.startsWith('/large/')) response.end(' '.repeat(256 * 1024));
  });
  const large = new HttpSessionConnector({ ...settings, baseUrl: baseUrl + '/large' });
  const slow = new HttpSessionConnector({ ...settings, baseUrl, timeoutMs: 75 });
  await assert.rejects(large.listSessions(), errorCode('invalid-response'));
  await assert.rejects(slow.listSessions(), errorCode('timeout'));
  const controller = new AbortController();
  controller.abort(Error('sensitive backend text'));
  await assert.rejects(large.listSessions({ signal: controller.signal }), errorCode('aborted'));
});

test('accepts HTTPS and literal loopback only, rejecting credentials in URLs and unsafe request input', async () => {
  assert.throws(() => new HttpSessionConnector({ ...settings, baseUrl: 'http://example.invalid' }), errorCode('invalid-config'));
  assert.throws(() => new HttpSessionConnector({ ...settings, baseUrl: 'http://localhost' }), errorCode('invalid-config'));
  assert.throws(() => new HttpSessionConnector({ ...settings, baseUrl: 'https://user:secret@example.invalid' }), errorCode('invalid-config'));
  assert.throws(() => new HttpSessionConnector({ ...settings, baseUrl: 'https://example.invalid?token=secret' }), errorCode('invalid-config'));
  assert.throws(() => new HttpSessionConnector({ baseUrl: 'https://example.invalid', token: token + '\n' }), errorCode('invalid-config'));
  assert.throws(() => new HttpSessionConnector({ ...settings, baseUrl: 'https://example.invalid', timeoutMs: 30001 }), errorCode('invalid-config'));
  const connector = new HttpSessionConnector({ ...settings, baseUrl: 'http://[::1]' });
  await assert.rejects(connector.inspectProgress('\uD800'), errorCode('invalid-request'));
  await assert.rejects(connector.sendFollowUp(opaqueId, { message: 'Check', idempotencyKey: 'bad\nheader' }), errorCode('invalid-request'));
  await assert.rejects(connector.sendFollowUp(opaqueId, { message: ' '.repeat(8), idempotencyKey: 'valid' }), errorCode('invalid-request'));
});

test('generation checks never fall back to ordinary writes or accept an unbound receipt', async t => {
  const paths: string[] = [];
  const baseUrl = await serve(t, (req, res) => {
    paths.push(req.url!);
    req.resume();
    if (paths.length === 1) return json(res, 404, {});
    json(res, 202, {
      sessionId: opaqueId, requestId: 'receipt', idempotencyKey: 'turn',
      generation: paths.length === 2 ? undefined : 'wrong',
    });
  });
  const client = new HttpSessionConnector({ baseUrl, token });
  const command = { message: 'review', idempotencyKey: 'turn', expectedGeneration: 'original' };
  await assert.rejects(client.sendFollowUp(opaqueId, { ...command, expectedGeneration: '' }), errorCode('invalid-request'));
  await assert.rejects(client.sendFollowUp(opaqueId, command), errorCode('not-found', 404));
  await assert.rejects(client.sendFollowUp(opaqueId, command), errorCode('invalid-response'));
  await assert.rejects(client.sendFollowUp(opaqueId, command), errorCode('invalid-response'));
  assert.deepEqual(paths, Array(3).fill('/v1/sessions/guarded-follow-ups'));
});

test('environment HTTP binds the project, name and key to a start receipt without retrying', async t => {
  const projects = ['atlas'];
  const environment = { projects, canStart: true, canFollowUp: false };
  const request = { project: 'atlas', name: 'build', message: 'Run checks', idempotencyKey: 'start-1' };
  const receipt = { sessionId: 'worker-1', requestId: 'accepted-1', idempotencyKey: 'start-1' };
  let mismatch = {};
  let calls = 0;
  const baseUrl = await serve(t, (req, res) => {
    calls++;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/fleet/v1/sessions');
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    assert.equal(req.headers['idempotency-key'], request.idempotencyKey);
    let body = '';
    req.setEncoding('utf8').on('data', part => { body += part; });
    req.on('end', () => {
      assert.deepEqual(JSON.parse(body), { project:'atlas', name:'build', message:'Run checks' });
      json(res, 202, { ...receipt, project:'atlas', name:'build', ...mismatch });
    });
  }) + '/fleet';
  const client = new HttpSessionConnector({ token, baseUrl, environment });
  projects.push('other');
  environment.canFollowUp = true;
  assert.deepEqual(client.capabilities, { projects:['atlas'], canStart:true, canFollowUp:false });
  await assert.rejects(new HttpSessionConnector({ token, baseUrl }).startSession(request), errorCode('denied'));
  await assert.rejects(client.startSession({ ...request, project:'other' }), errorCode('denied'));
  for (const bad of [{name:'../bad'}, {message:' '}, {idempotencyKey:'bad key'}]) {
    await assert.rejects(client.startSession({ ...request, ...bad }), errorCode('invalid-request'));
  }
  await assert.rejects(client.startSession(request, {signal:AbortSignal.abort()}), errorCode('aborted'));
  assert.equal(calls, 0);
  assert.deepEqual(await client.startSession(request), receipt);
  for (mismatch of [{project:'other'}, {name:'other'}, {sessionId:''}, {requestId:''}, {idempotencyKey:'bad'}]) {
    await assert.rejects(client.startSession(request), errorCode('invalid-response'));
  }
  assert.equal(calls, 6);
});

test('environment HTTP restricts discovery, progress and guarded writes to current authorized generations', async t => {
  const row = { id:'visible', project:'atlas', generation:'g1', name:'build', state:'running', canFollowUp:true };
  let current = { ...row };
  let posts = 0;
  const baseUrl = await serve(t, (req, res) => {
    if (req.url === '/v1/sessions') return json(res, 200, {sessions:[
      row, {...row,id:'hidden',project:'private'}, {...row,id:'legacy',project:undefined},
    ]});
    if (req.url === '/v1/sessions/progress?sessionId=visible') return json(res, 200, { ...current, sessionId:'visible' });
    assert.equal(req.url, '/v1/sessions/guarded-follow-ups');
    assert.equal(req.method, 'POST');
    posts++;
    let body = '';
    req.setEncoding('utf8').on('data', part => { body += part; });
    req.on('end', () => {
      assert.deepEqual(JSON.parse(body), {sessionId:'visible', message:'check', expectedGeneration:'g1'});
      json(res, 202, { sessionId:'visible', generation:'g1', requestId:'r', idempotencyKey:'key' });
    });
  });
  const environment = { projects:['atlas'], canStart:false, canFollowUp:true };
  const client = new HttpSessionConnector({ baseUrl, token, environment });
  assert.deepEqual(await client.listSessions(), [row]);
  const request = { message:'check', idempotencyKey:'key', expectedGeneration:'g1' };
  await assert.rejects(client.sendFollowUp(row.id,{...request,expectedGeneration:undefined}), errorCode('denied'));
  for (const change of [{project:'other'}, {generation:'g2'}, {state:'waiting'}, {canFollowUp:false}]) {
    current = { ...row, ...change };
    await assert.rejects(client.sendFollowUp(row.id, request), errorCode('denied'));
  }
  current = { ...row, generation:'' };
  await assert.rejects(client.inspectProgress(row.id), errorCode('invalid-response'));
  assert.equal(posts, 0);
  current = row;
  assert.equal((await client.sendFollowUp(row.id, request)).requestId, 'r');
  assert.equal(posts, 1);
});

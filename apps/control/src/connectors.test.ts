import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { SessionConnectorError } from '@fleet/core/dist/session-connector';
import { loadConnectors } from './connectors';

const ENV = 'FLEET_CONNECTORS_FILE';
const token = 'fixture-secret';
const denied = { code: 'denied' };
const linux = { skip: process.platform !== 'linux' };

function configure(t: TestContext, file?: string) {
  const previous = process.env[ENV];
  if (file === undefined) delete process.env[ENV];
  else process.env[ENV] = file;
  t.after(() => {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  });
}

function fileFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'fleet-connector-'));
  const file = join(directory, 'settings.json');
  writeFileSync(file, '{}', { mode: 0o600, flag: 'wx' });
  const files = [file];
  t.after(() => {
    for (const item of files.reverse()) unlinkSync(item);
    rmdirSync(directory);
  });
  return {
    file,
    write: (data: unknown) => writeFileSync(file, JSON.stringify(data)),
    link: () => {
      const link = join(directory, 'settings-link.json');
      symlinkSync(file, link);
      files.push(link);
      return link;
    },
  };
}

function setting(baseUrl = 'https://backend.example.invalid') {
  return {
    name: 'external-work', driver: 'http', baseUrl, token,
    sessions: [{ id: '../opaque/read', alias: 'read-only' }, { id: 'some/opaque+id', alias: 'work-tree', allowFollowUp: true }],
  };
}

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

test('connectors are disabled by default', t => {
  configure(t);
  assert.equal(loadConnectors().size, 0);
});

test('an explicitly configured relative path is rejected without printing it', t => {
  configure(t, 'path/with/private-name.json');
  assert.throws(loadConnectors, (error: unknown) => {
    assert.ok(error instanceof SessionConnectorError);
    assert.equal(error.code, 'invalid-config');
    assert.doesNotMatch(error.stack ?? '', /private-name/);
    return true;
  });
});

test('rejects readable-by-others configuration, symlinks, and oversized files', linux, t => {
  const fixture = fileFixture(t);
  configure(t, fixture.file);
  fixture.write({ connectors: [] });
  assert.equal(loadConnectors().size, 0);
  chmodSync(fixture.file, 0o644);
  assert.throws(loadConnectors, { code: 'invalid-config' });
  chmodSync(fixture.file, 0o600);
  process.env[ENV] = fixture.link();
  assert.throws(loadConnectors, { code: 'invalid-config' });
  process.env[ENV] = fixture.file;
  fixture.write({ connectors: [], padding: ' '.repeat(64 * 1024) });
  assert.throws(loadConnectors, { code: 'invalid-config' });
});

test('rejects invalid and ambiguous operator scope without disclosing configuration', linux, t => {
  const fixture = fileFixture(t);
  configure(t, fixture.file);
  const valid = setting();
  for (const invalid of [
    { connectors: [valid, valid] },
    { connectors: [{ ...valid, driver: 'aoe' }] },
    { connectors: [{ ...valid, name: 'Not-A-Slug' }] },
    { connectors: [{ ...valid, baseUrl: 'http://backend.example.invalid' }] },
    { connectors: [{ ...valid, sessions: [] }] },
    { connectors: [{ ...valid, sessions: [valid.sessions[0], valid.sessions[0]] }] },
    { connectors: [{ ...valid, sessions: [...valid.sessions, { id: 'other', alias: 'work-tree' }] }] },
    { connectors: [{ ...valid, sessions: [...valid.sessions, { id: 'some/opaque+id', alias: 'other' }] }] },
    { connectors: [{ ...valid, sessions: [{ id: 'valid-id', alias: 'scope', allowFollowUp: 'yes' }] }] },
  ]) {
    fixture.write(invalid);
    assert.throws(loadConnectors, (error: unknown) => {
      assert.ok(error instanceof SessionConnectorError);
      assert.equal(error.code, 'invalid-config');
      assert.doesNotMatch(error.stack ?? '', /fixture-secret|backend\.example/);
      return true;
    });
  }
  writeFileSync(fixture.file, '{"credential":"fixture-secret",');
  assert.throws(loadConnectors, { code: 'invalid-config', message: 'Invalid session connector configuration' });
});

test('AoE configuration allows only a private socket and read-only aliases', linux, async t => {
  const fixture = fileFixture(t);
  configure(t, fixture.file);
  const entry = {
    name: 'private-aoe', driver: 'aoe',
    socketPath: '/private/aoe/api.sock', sessions: [{ id: 'opaque', alias: 'worker' }],
  };
  for (const invalid of [
    { ...entry, token },
    { ...entry, baseUrl: 'https://backend.example.invalid' },
    { ...entry, socketPath: '/private/../aoe/api.sock' },
    { ...entry, sessions: [{ ...entry.sessions[0], allowFollowUp: false }] },
    { ...entry, sessions: [{ ...entry.sessions[0], allowFollowUp: true }] },
    { ...entry, sessions: [{ ...entry.sessions[0], expectedGeneration: 'fixture-generation' }] },
  ]) {
    fixture.write({ connectors: [invalid] });
    assert.throws(loadConnectors, { code: 'invalid-config' });
  }
  fixture.write({ connectors: [entry] });
  const connector = loadConnectors().get('private-aoe');
  assert.ok(connector);
  await assert.rejects(connector.sendFollowUp('opaque', { message: 'fixture', idempotencyKey: 'one' }), denied);
});

test('exposes only exact configured IDs and aliases and allows opt-in follow-up only for running work', linux, async t => {
  const config = fileFixture(t);
  configure(t, config.file);
  const visible = setting().sessions.map(session => session.id);
  const [readOnlyId, writableId] = visible;
  let state = 'running';
  let canFollowUp = true;
  let progressReads = 0;
  let onProgress: (() => void) | undefined;
  const posts: Array<{ sessionId: string; message: string; key: string }> = [];
  const baseUrl = await serve(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== 'Bearer ' + token) {
      response.statusCode = 401;
      response.end('{}');
    } else if (url.pathname === '/v1/sessions') {
      response.end(JSON.stringify({ sessions: [...visible, 'unscoped'].map(id => ({
        id, name: 'untrusted-name', state, canFollowUp,
      })) }));
    } else if (url.pathname === '/v1/sessions/progress') {
      progressReads++;
      onProgress?.();
      response.end(JSON.stringify({ sessionId: url.searchParams.get('sessionId'), state, canFollowUp }));
    } else if (url.pathname === '/v1/sessions/follow-ups') {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const { sessionId, message } = JSON.parse(body);
        const key = String(request.headers['idempotency-key']);
        posts.push({ sessionId, message, key });
        response.statusCode = 202;
        response.end(JSON.stringify({ sessionId, idempotencyKey: key, requestId: 'accepted' }));
      });
    } else {
      response.statusCode = 404;
      response.end('{}');
    }
  });
  config.write({ connectors: [setting(baseUrl)] });
  const connector = loadConnectors().get('external-work');
  assert.ok(connector);
  assert.deepEqual(await connector.listSessions(), [
    { id: readOnlyId, name: 'read-only', state: 'running', canFollowUp: false },
    { id: writableId, name: 'work-tree', state: 'running', canFollowUp: true },
  ]);
  const followUp = { message: 'Inspect the current checks', idempotencyKey: 'request-key' };
  await assert.rejects(connector.inspectProgress('work-tree'), denied);
  await assert.rejects(connector.inspectProgress('unscoped'), denied);
  await assert.rejects(connector.sendFollowUp('unscoped', followUp), denied);
  await assert.rejects(connector.sendFollowUp(readOnlyId, followUp), denied);
  for (const message of ['Approve the pending request', 'push --force today', 'drop database staging']) {
    await assert.rejects(connector.sendFollowUp(writableId, { ...followUp, message }), denied);
  }
  assert.equal(progressReads, 0);
  assert.equal((await connector.inspectProgress(readOnlyId)).canFollowUp, false);
  for (state of ['waiting', 'idle', 'completed']) {
    assert.equal((await connector.inspectProgress(writableId)).canFollowUp, false);
    await assert.rejects(connector.sendFollowUp(writableId, followUp), denied);
  }
  state = 'running';
  canFollowUp = false;
  await assert.rejects(connector.sendFollowUp(writableId, followUp), denied);
  assert.deepEqual(posts, []);
  canFollowUp = true;
  const message = followUp.message;
  onProgress = () => { followUp.message = 'Approve the pending request'; };
  assert.deepEqual(await connector.sendFollowUp(writableId, followUp),
    { sessionId: writableId, idempotencyKey: 'request-key', requestId: 'accepted' });
  assert.deepEqual(posts, [{ sessionId: writableId, message, key: 'request-key' }]);
});

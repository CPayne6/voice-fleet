'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createRuntime } = require('./plugin-runtime.cjs');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
test('isolated enrollment, stable resume, lock, and local revoke', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-plugin-'));
  const workspace = path.join(dir, 'repo');
  fs.mkdirSync(workspace);
  let descriptor,
    starts = 0,
    opens = 0,
    polls = 0;
  const id = randomUUID(),
    bindingId = randomUUID(),
    code = 'abcd-efgh';
  const expiresAt = new Date(Date.now() + 60000).toISOString();
  const request = async (route, body) => {
    if (route.endsWith('/start')) {
      starts++;
      descriptor = body.bindings[0];
      return {
        id,
        code,
        expiresAt,
        verificationUri: 'https://owner.example/device?code=' + code,
        intervalSeconds: 1,
      };
    }
    if (route.endsWith('/poll')) return { status: 'approved' };
    return { id, bindings: [{ ...descriptor, id: bindingId, grant: 'read' }] };
  };
  const options = {
    stateDirectory: path.join(dir, 'state'),
    openBrowser: () => assert.fail('must not launch a second window'),
    request,
    runOnce: async () => {
      polls++;
    },
    pollIntervalMs: 10,
  };
  const input = {
    deviceOrigin: 'https://device.example',
    ownerOrigin: 'https://owner.example',
    provider: 'codex',
    workspace,
    alias: 'atlas',
    openApproval: (url) => {
      assert.equal(url, 'https://owner.example/device?code=' + code);
      opens++;
    },
  };
  const a = createRuntime(options);
  assert.deepEqual(a.status(), { state: 'idle' });
  assert.deepEqual(await a.connect(input), { state: 'linked' });
  await delay(20);
  assert.equal(a.status().state, 'online');
  const b = createRuntime(options);
  await assert.rejects(b.connect(input));
  await assert.rejects(b.disconnect());
  assert.equal(a.status().state, 'online');
  await a.close();
  assert.deepEqual(await b.connect(input), { state: 'linked' });
  assert.equal(starts, 1);
  assert.equal(opens, 1);
  assert.ok(polls > 0);
  await b.disconnect();
  assert.equal(b.status().state, 'revoked');
  const c = createRuntime(options);
  await c.connect(input);
  assert.equal(starts, 2);
  await c.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
test('rejects invalid aliases and missing browser before enrollment', async () => {
  const r = createRuntime({ openBrowser: () => {} });
  await assert.rejects(
    r.connect({
      deviceOrigin: 'https://d.example',
      ownerOrigin: 'https://o.example',
      provider: 'codex',
      workspace: os.tmpdir(),
      alias: 'bad--name',
    }),
  );
  await r.close();
});

test('late provider persistence is rejected after shutdown', async () => {
  const { runOnce } = require('./cli.cjs'),
    { store, load } = require('./state.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-late-')),
    file = path.join(dir, 'device.json');
  const id = randomUUID(),
    member = randomUUID();
  store(
    file,
    {
      id,
      origin: 'https://device.example',
      proof: 'test',
      revoked: false,
      bindings: [
        { id: member, sessionId: 's', generation: 'g', provider: 'codex', workspace: dir, grant: 'followup' },
      ],
    },
    { create: true },
  );
  let persist,
    open = true;
  const send = async (_base, route) =>
    route.endsWith('/poll-operations')
      ? { request: { id: 'r', op: 'followup', sessionId: 's', generation: 'g' } }
      : { ok: true };
  await runOnce(
    file,
    member,
    send,
    async (active, _request, save) => {
      persist = () => save({ ...active, providerId: 'late' });
      return {};
    },
    () => {
      if (!open) throw Error('Stopped');
    },
  );
  open = false;
  assert.throws(persist, /Stopped/);
  assert.equal(load(file).bindings[0].providerId, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('disconnect during pending enrollment prevents late claim', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-pending-'));
  let resolveStart;
  const started = new Promise((r) => {
    resolveStart = r;
  });
  const r = createRuntime({
    stateDirectory: path.join(dir, 'state'),
    openBrowser: () => assert.fail('must not open'),
    request: async () => started,
  });
  const pending = r.connect({
    deviceOrigin: 'https://device.example',
    ownerOrigin: 'https://owner.example',
    provider: 'claude',
    workspace: dir,
    alias: 'atlas',
  });
  const stopping = r.disconnect();
  resolveStart({
    id: randomUUID(),
    code: 'abcd-efgh',
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    verificationUri: 'https://owner.example/device?code=abcd-efgh',
  });
  await assert.rejects(pending);
  await stopping;
  assert.equal(r.status().state, 'revoked');
  await r.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('explicit reconnect after remote revocation requires fresh existing-chat approval', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-existing-reapprove-'));
  let starts = 0,
    descriptor,
    currentId,
    denied = true;
  const request = async (route, body) => {
    if (route.endsWith('/start')) {
      starts++;
      descriptor = body.bindings[0];
      currentId = randomUUID();
      return {
        id: currentId,
        code: 'abcd-efgh',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        verificationUri: 'https://owner.example/device?code=abcd-efgh',
        intervalSeconds: 1,
      };
    }
    if (route.endsWith('/poll')) return { status: 'approved' };
    return { id: currentId, bindings: [{ ...descriptor, id: randomUUID(), grant: 'followup' }] };
  };
  const send = async (_base, route) => {
    if (denied) throw Object.assign(Error('denied'), { status: 401 });
    if (route.endsWith('/poll-operations')) return { request: null };
    return { ok: true };
  };
  const runtime = createRuntime({
    stateDirectory: path.join(dir, 'state'),
    openBrowser: () => {},
    request,
    send,
    pollIntervalMs: 10,
  });
  const input = {
    deviceOrigin: 'https://device.example',
    ownerOrigin: 'https://owner.example',
    provider: 'codex',
    workspace: dir,
    alias: 'atlas',
    localIdentity: 'host-chat',
  };
  try {
    await runtime.linkExisting(input);
    for (let i = 0; i < 100 && runtime.status().state !== 'revoked'; i++) await delay(20);
    assert.equal(runtime.status().state, 'revoked');
    denied = false;
    await runtime.linkExisting(input);
    assert.equal(starts, 2);
  } finally {
    await runtime.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('managed connect after a remotely revoked existing chat uses a separate group', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-mode-switch-'));
  let starts = 0,
    descriptor,
    currentId;
  const request = async (route, body) => {
    if (route.endsWith('/start')) {
      starts++;
      descriptor = body.bindings[0];
      currentId = randomUUID();
      return {
        id: currentId,
        code: 'abcd-efgh',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        verificationUri: 'https://owner.example/device?code=abcd-efgh',
        intervalSeconds: 1,
      };
    }
    if (route.endsWith('/poll')) return { status: 'approved' };
    return { id: currentId, bindings: [{ ...descriptor, id: randomUUID(), grant: 'followup' }] };
  };
  const runtime = createRuntime({
    stateDirectory: path.join(dir, 'state'),
    openBrowser: () => {},
    request,
    send: async () => {
      throw Object.assign(Error('denied'), { status: 401 });
    },
    runOnce: async () => {},
    pollIntervalMs: 10,
  });
  const input = {
    deviceOrigin: 'https://device.example',
    ownerOrigin: 'https://owner.example',
    provider: 'codex',
    workspace: dir,
    alias: 'atlas',
    localIdentity: 'host-chat',
  };
  try {
    await runtime.linkExisting(input);
    for (let i = 0; i < 100 && runtime.status().state !== 'revoked'; i++) await delay(20);
    assert.equal(runtime.status().state, 'revoked');
    await runtime.connect(input);
    assert.equal(starts, 2);
    assert.equal(fs.readdirSync(path.join(dir, 'state')).filter((x) => x.endsWith('.json')).length, 2);
  } finally {
    await runtime.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

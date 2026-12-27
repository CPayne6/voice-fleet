'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { randomUUID } = require('node:crypto');
const { store, load } = require('./state.cjs');
const { createExisting, identity } = require('./existing-relay.cjs');
function fixture(shareAnswers = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-existing-')),
    file = path.join(dir, 'state.json'),
    host = 'verified-chat-a',
    hostHash = identity(host),
    binding = {
      id: randomUUID(),
      sessionId: 'opaque-s',
      generation: 'opaque-g',
      grant: 'followup',
      shareAnswers,
    };
  store(
    file,
    { id: randomUUID(), proof: 'private', origin: 'https://device.example', hostHash, bindings: [binding] },
    { create: true },
  );
  const finishes = [];
  let item,
    revoked = false,
    acks = 0,
    mode,
    dropResult = false;
  const send = async (_base, route, body) => {
    if (revoked) throw Object.assign(Error('denied'), { status: 401 });
    if (route.endsWith('/finish-delegation')) finishes.push(body);
    if (route.endsWith('/authorize')) {
      if (mode) await mode();
      return { sessionId: binding.sessionId, generation: binding.generation, grant: 'followup' };
    }
    if (route.endsWith('/poll-operations')) {
      const request = item;
      item = undefined;
      return { request };
    }
    if (route.endsWith('/result')) {
      if (dropResult) throw Error('response lost');
      acks++;
      return { ok: true };
    }
    return { ok: true };
  };
  const relay = createExisting({ file, hostHash, guard: () => {}, send });
  return {
    dir,
    file,
    host,
    relay,
    finishes,
    deliver: (message, key, managerVoice = false) => {
      item = {
        managerVoice,
        id: randomUUID(),
        op: 'followup',
        sessionId: binding.sessionId,
        generation: binding.generation,
        message,
        idempotencyKey: key,
      };
    },
    revoke: () => {
      revoked = true;
    },
    setMode: (value) => {
      mode = value;
    },
    loseResult: () => {
      dropResult = true;
    },
    acks: () => acks,
  };
}
test('voice replies are opt-in, filtered, and excluded from status and the event outbox', async () => {
  for (const [enabled, answer, expected] of [
    [true, 'Both checks passed.', 'Both checks passed.'],
    [false, 'Do not share this.', undefined],
    [true, 'The secret is hidden.', undefined],
  ]) {
    const f = fixture(enabled);
    try {
      const waiting = f.relay.waitExisting({ localIdentity: f.host });
      f.deliver('please inspect', 'one', true);
      await f.relay.cycle();
      const { receipt } = await waiting;
      await f.relay.replyExisting({ localIdentity: f.host, receipt, answer });
      assert.equal(f.finishes.length, 1);
      assert.equal(f.finishes[0].receipt, receipt);
      assert.equal(f.finishes[0].answer, expected);
      const member = load(f.file).bindings[0];
      assert.equal(member.lastAnswer, undefined);
      assert.equal(member.outbox?.length ?? 0, 0);
      assert.equal(member.existingBusy, false);
    } finally {
      f.relay.stop();
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  }
});
test('one exact host receives and replies once; other chat and replay denied', async () => {
  const f = fixture();
  try {
    assert.throws(() => f.relay.waitExisting({ localIdentity: 'other' }));
    const waiting = f.relay.waitExisting({ localIdentity: f.host });
    f.deliver('please inspect', 'one');
    await f.relay.cycle();
    const received = await waiting;
    assert.equal(received.instruction, 'please inspect');
    await assert.rejects(
      f.relay.replyExisting({ localIdentity: 'other', receipt: received.receipt, answer: 'answer' }),
    );
    assert.deepEqual(
      await f.relay.replyExisting({ localIdentity: f.host, receipt: received.receipt, answer: 'answer' }),
      { state: 'completed' },
    );
    await assert.rejects(
      f.relay.replyExisting({ localIdentity: f.host, receipt: received.receipt, answer: 'again' }),
    );
    assert.equal(load(f.file).bindings[0].lastAnswer, 'answer');
    const again = f.relay.waitExisting({ localIdentity: f.host });
    f.deliver('please inspect', 'one');
    await assert.rejects(f.relay.cycle());
    f.relay.stop();
    assert.equal(await again, null);
    assert.equal(f.acks(), 1);
  } finally {
    f.relay.stop();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
test('revocation and cancelled waiter never release instructions', async () => {
  const f = fixture();
  try {
    const abort = new AbortController(),
      waiting = f.relay.waitExisting({ localIdentity: f.host, signal: abort.signal });
    abort.abort();
    assert.equal(await waiting, null);
    f.deliver('please inspect', 'two');
    await assert.rejects(f.relay.cycle());
    const next = f.relay.waitExisting({ localIdentity: f.host });
    f.revoke();
    f.deliver('please inspect', 'three');
    await f.relay.cycle();
    f.relay.stop();
    assert.equal(await next, null);
  } finally {
    f.relay.stop();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a cancelled waiter cannot deliver to a replacement while authorization is in flight', async () => {
  const f = fixture();
  try {
    let resume, started;
    const startedPromise = new Promise((r) => (started = r)),
      paused = new Promise((r) => (resume = r));
    f.setMode(async () => {
      started();
      await paused;
    });
    const abort = new AbortController(),
      first = f.relay.waitExisting({ localIdentity: f.host, signal: abort.signal });
    f.deliver('one', 'race');
    const operation = f.relay.cycle();
    await startedPromise;
    abort.abort();
    assert.equal(await first, null);
    const next = f.relay.waitExisting({ localIdentity: f.host });
    resume();
    await assert.rejects(operation);
    f.relay.stop();
    assert.equal(await next, null);
    assert.equal(f.acks(), 0);
  } finally {
    f.relay.stop();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});
test('a stopped accepted delivery remains unknown and cannot be replayed after restart', async () => {
  const f = fixture();
  try {
    const pending = f.relay.waitExisting({ localIdentity: f.host });
    f.deliver('one', 'uncertain');
    await f.relay.cycle();
    await pending;
    f.relay.stop();
    const again = createExisting({ file: f.file, hostHash: identity(f.host), guard: () => {} });
    assert.equal(again.interrupted(), true);
    assert.throws(() => again.waitExisting({ localIdentity: f.host }), /busy/);
    again.stop();
  } finally {
    f.relay.stop();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('lost result acknowledgement stays interrupted and does not deliver', async () => {
  const f = fixture();
  try {
    const pending = f.relay.waitExisting({ localIdentity: f.host });
    f.deliver('one', 'lost');
    f.loseResult();
    await assert.rejects(f.relay.cycle(), /response lost/);
    assert.equal(f.relay.interrupted(), true);
    f.relay.stop();
    assert.equal(await pending, null);
    const restored = createExisting({ file: f.file, hostHash: identity(f.host), guard: () => {} });
    assert.equal(restored.interrupted(), true);
    assert.throws(() => restored.waitExisting({ localIdentity: f.host }), /busy/);
    restored.stop();
  } finally {
    f.relay.stop();
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

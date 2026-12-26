'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const http = require('node:http');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const timeout = (promise, ms = 20000) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(Error('Timed out')), ms).unref()),
  ]);
function respond(res, text) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  let n = 0;
  const event = (type, body) =>
    res.write(
      'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...body, sequence_number: n++ }) + '\n\n',
    );
  const response = {
    id: 'resp_' + text,
    object: 'response',
    created_at: 1700000000,
    status: 'in_progress',
    output: [],
  };
  const item = { id: 'msg_' + text, type: 'message', role: 'assistant', status: 'in_progress', content: [] };
  event('response.created', { response });
  event('response.output_item.added', { output_index: 0, item });
  event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text });
  item.status = 'completed';
  item.content = [{ type: 'output_text', text, annotations: [] }];
  event('response.output_item.done', { output_index: 0, item });
  event('response.completed', {
    response: {
      ...response,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 10, output_tokens: 8, total_tokens: 18 },
    },
  });
  res.end();
}
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-codex-probe-'));
  let held, releaseHold;
  const heldReady = new Promise((r) => (releaseHold = r));
  const fixture = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) {
      body += c;
      if (body.length > 2e6) {
        res.writeHead(413).end();
        return;
      }
    }
    if (body.includes('fleet-desktop-unique')) return respond(res, 'desktop-answer');
    if (body.includes('fleet-alpha-unique')) {
      held = res;
      releaseHold();
      return;
    }
    if (body.includes('fleet-beta-unique')) return respond(res, 'beta-answer');
    res.writeHead(400).end();
  });
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${fixture.address().port}/v1`;
  const env = {};
  for (const k of ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT'])
    if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    CODEX_HOME: root,
    HOME: root,
    USERPROFILE: root,
    APPDATA: root,
    LOCALAPPDATA: root,
    CODEX_API_KEY: 'fixture-only',
    CI: '1',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost',
  });
  const args = [
    'app-server',
    '--listen',
    'stdio://',
    '-c',
    'model_provider="fleet"',
    '-c',
    'model_providers.fleet.name="Fleet"',
    '-c',
    'model_providers.fleet.wire_api="responses"',
    '-c',
    'model_providers.fleet.env_key="CODEX_API_KEY"',
    '-c',
    'model_providers.fleet.supports_websockets=false',
    '-c',
    'model_providers.fleet.base_url=' + JSON.stringify(base),
  ];
  if (process.platform === 'win32') args.push('-c', 'windows.sandbox="unelevated"');
  const child = spawn('codex', args, { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let seq = 0;
  const pending = new Map(),
    events = [];
  let notify = () => {};
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const x = JSON.parse(line);
      if (x.id != null && pending.has(x.id)) {
        const p = pending.get(x.id);
        pending.delete(x.id);
        x.error ? p.reject(Object.assign(Error(x.error.message), { rpc: true })) : p.resolve(x.result);
      } else if (x.method) {
        events.push(x);
        notify();
      }
    } catch {}
  });
  function request(method, params) {
    return timeout(
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      }),
    );
  }
  async function waitEvent(predicate) {
    for (;;) {
      const found = events.find(predicate);
      if (found) return found;
      await timeout(new Promise((r) => (notify = r)));
    }
  }
  try {
    await request('initialize', {
      clientInfo: { name: 'fleet-local-probe', version: '1.0.0' },
      capabilities: {},
    });
    child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
    const opts = {
      cwd: root,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      model: 'gpt-5',
      modelProvider: 'fleet',
    };
    const first = await request('thread/start', opts),
      second = await request('thread/start', opts);
    const a = first.thread.id,
      b = second.thread.id;
    assert(a && b && a !== b);
    const loaded = await request('thread/loaded/list', {});
    assert(loaded.data.includes(a) && loaded.data.includes(b));
    let rejected = false;
    try {
      await request('turn/steer', {
        threadId: a,
        expectedTurnId: '00000000-0000-4000-8000-000000000000',
        input: [{ type: 'text', text: 'fixture', text_elements: [] }],
      });
    } catch (e) {
      if (!e.rpc) throw e;
      rejected = true;
    }
    assert(rejected, 'Expected a real RPC rejection');
    const start = (threadId, text) =>
      request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
    const turnA = await start(a, 'fleet-alpha-unique');
    await timeout(heldReady);
    const turnB = await start(b, 'fleet-beta-unique');
    const idA = turnA.turn.id,
      idB = turnB.turn.id;
    assert(idA && idB && idA !== idB);
    const completed = (thread, id) => (x) =>
      x.method === 'turn/completed' && x.params.threadId === thread && x.params.turn.id === id;
    await waitEvent(completed(b, idB));
    assert(!events.some(completed(a, idA)), 'Alpha unexpectedly completed before release');
    respond(held, 'alpha-answer');
    await waitEvent(completed(a, idA));
    const desktop = await start(a, 'fleet-desktop-unique');
    const idDesktop = desktop.turn.id;
    assert(idDesktop && idDesktop !== idA);
    await waitEvent(completed(a, idDesktop));
    const answer = (thread, id) =>
      events
        .filter(
          (x) =>
            x.method === 'item/completed' &&
            x.params.threadId === thread &&
            x.params.turnId === id &&
            x.params.item?.type === 'agentMessage',
        )
        .map((x) => x.params.item.text);
    assert.deepEqual(answer(a, idA), ['alpha-answer']);
    assert.deepEqual(answer(b, idB), ['beta-answer']);
    assert.deepEqual(answer(a, idB), []);
    assert.deepEqual(answer(b, idA), []);
    assert.deepEqual(answer(a, idDesktop), ['desktop-answer']);
    assert.deepEqual(answer(a, '00000000-0000-4000-8000-000000000000'), []);
    assert.deepEqual(answer(a, idA), ['alpha-answer']);
    console.log(
      'PASS: interleaved disposable threads and a competing same-thread turn attributed by exact threadId and turnId; wrong-turn steer received an RPC rejection.',
    );
  } finally {
    if (held && !held.writableEnded) held.destroy();
    child.stdin.end();
    child.kill();
    await Promise.race([once(child, 'exit').catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    fixture.closeAllConnections();
    await new Promise((r) => fixture.close(r));
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 60, retryDelay: 250 });
  }
})().catch((e) => {
  console.error(e.stack || e.message);
  process.exitCode = 1;
});

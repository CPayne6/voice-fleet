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
function respond(res, tool, step, receipt) {
  const final = step > 3;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  let n = 0;
  const event = (type, body) =>
    res.write(
      'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...body, sequence_number: n++ }) + '\n\n',
    );
  const response = {
    id: 'resp_fixture',
    object: 'response',
    created_at: 1700000000,
    status: 'in_progress',
    output: [],
  };
  const item = final
    ? { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'in_progress', content: [] }
    : {
        id: 'fc_fixture_' + step,
        type: 'function_call',
        call_id: 'call_fixture_' + step,
        name: ['link_this_chat', 'wait_for_phone', 'reply_to_phone'][step - 1],
        namespace: tool,
        arguments: step === 3 ? JSON.stringify({ receipt, answer: 'fixture-answer' }) : '{}',
        status: 'in_progress',
      };
  event('response.created', { response });
  event('response.output_item.added', { output_index: 0, item });
  if (final) {
    event('response.output_text.delta', {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: 'done',
    });
    item.content = [{ type: 'output_text', text: 'done', annotations: [] }];
  }
  item.status = 'completed';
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
  const record = path.join(root, 'record.jsonl');
  let calls = 0,
    held,
    fixtureError;
  let releaseReady;
  const heldReady = new Promise((r) => (releaseReady = r));
  const fixture = http.createServer(async (req, res) => {
    try {
      let body = '';
      for await (const c of req) body += c;
      if (body.includes('fixture-decoy-prompt')) {
        held = res;
        releaseReady();
        return;
      }
      const json = JSON.parse(body);
      const tool = (json.tools || []).find((x) => typeof x.name === 'string' && x.name === 'mcp__fleet');
      if (!tool) {
        res.writeHead(400).end();
        return;
      }
      const receiptMatch = body.match(/receipt\\"\s*:\s*\\"([0-9a-f-]{36})/);
      calls++;
      if (calls === 2) {
        for (let i = 0; i < 500; i++) {
          if (fs.existsSync(record) && fs.readFileSync(record, 'utf8').includes('linked')) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        assert(
          fs.existsSync(record) && fs.readFileSync(record, 'utf8').includes('linked'),
          'Link did not complete',
        );
      }
      if (calls === 3) assert(body.includes('fixture-phone-instruction') && !!receiptMatch);
      if (calls === 4) assert(body.includes('completed'));
      respond(res, tool.name, calls, receiptMatch?.[1]);
    } catch (error) {
      fixtureError = error;
      res.writeHead(500).end();
    }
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
  args.push(
    '-c',
    'mcp_servers.fleet.default_tools_approval_mode="approve"',
    '-c',
    'mcp_servers.fleet.command=' + JSON.stringify(process.execPath),
    '-c',
    'mcp_servers.fleet.args=' + JSON.stringify([path.join(__dirname, 'real-runtime-server.cjs'), record]),
  );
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
    const inventory = await request('mcpServerStatus/list', {});
    assert(
      inventory.data.some(
        (x) =>
          x.name === 'fleet' &&
          !x.toolsError &&
          x.tools.link_this_chat &&
          x.tools.wait_for_phone &&
          x.tools.reply_to_phone,
      ),
    );
    const first = await request('thread/start', opts),
      second = await request('thread/start', opts);
    const a = first.thread.id,
      b = second.thread.id;
    assert(a && b && a !== b);
    const decoy = await request('turn/start', {
      threadId: b,
      input: [{ type: 'text', text: 'fixture-decoy-prompt', text_elements: [] }],
    });
    await timeout(heldReady);
    const turn = await request('turn/start', {
      threadId: a,
      input: [{ type: 'text', text: 'Call the fixture listen tool.', text_elements: [] }],
    });
    const done = await waitEvent(
      (x) => x.method === 'turn/completed' && x.params.threadId === a && x.params.turn.id === turn.turn.id,
    );
    if (fixtureError) throw fixtureError;
    assert.equal(done.params.turn.status, 'completed');
    assert(!events.some((x) => x.method === 'turn/completed' && x.params.threadId === b));
    respond(held, 'mcp__fleet', 4);
    await waitEvent(
      (x) => x.method === 'turn/completed' && x.params.threadId === b && x.params.turn.id === decoy.turn.id,
    );
    const rows = fs.readFileSync(record, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(
      rows.map((x) => x.event),
      ['linked', 'wait', 'phone', 'accepted', 'reply'],
    );
    const items = events.filter(
      (x) => x.method === 'item/completed' && x.params.item?.type === 'mcpToolCall',
    );
    assert.equal(items.length, 3);
    assert(items.every((x) => x.params.threadId === a && x.params.item.status === 'completed'));
    assert(!events.some((x) => x.params?.threadId === b && x.params?.item?.type === 'mcpToolCall'));
    console.log(
      'PASS: actual Codex host and Fleet runtime delivered a synthetic phone instruction and reply to the exact thread.',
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

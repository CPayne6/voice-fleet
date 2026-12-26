'use strict';
const readline = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createServer } = require('../../packages/fleet-connect/plugin-server.cjs');
const { createRuntime } = require('../../packages/fleet-connect/plugin-runtime.cjs');
const { load } = require('../../packages/fleet-connect/state.cjs');
const record = process.argv[2],
  root = path.dirname(record);
const id = randomUUID(),
  bindingId = randomUUID();
let descriptor,
  waiting = false,
  delivered = false;
const log = (event) => fs.appendFileSync(record, JSON.stringify({ event }) + '\n');
const request = async (route, body) => {
  if (route.endsWith('/start')) {
    descriptor = body.bindings[0];
    return {
      id,
      code: 'abcd-efgh',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      verificationUri: 'https://owner.example/device?code=abcd-efgh',
      intervalSeconds: 1,
    };
  }
  if (route.endsWith('/poll')) return { status: 'approved' };
  return { id, bindings: [{ ...descriptor, id: bindingId, grant: 'followup' }] };
};
const send = async (_base, route, body) => {
  if (route.endsWith('/authorize'))
    return { sessionId: descriptor.sessionId, generation: descriptor.generation, grant: 'followup' };
  if (route.endsWith('/poll-operations')) {
    if (waiting && !delivered) {
      delivered = true;
      log('phone');
      return {
        request: {
          id: 'fixture-request',
          op: 'followup',
          sessionId: descriptor.sessionId,
          generation: descriptor.generation,
          message: 'fixture-phone-instruction',
          idempotencyKey: 'fixture-key',
        },
      };
    }
    return { request: null };
  }
  if (route.endsWith('/result')) {
    log('accepted');
    return { ok: true };
  }
  if (route.endsWith('/events')) return { ok: true };
  throw Error('Unexpected fixture route');
};
const runtime = createRuntime({
  stateDirectory: path.join(root, 'state'),
  openBrowser: () => {},
  request,
  send,
  pollIntervalMs: 20,
});
const link = runtime.linkExisting;
runtime.linkExisting = async (input) => {
  const out = await link(input);
  log('linked');
  return out;
};
const wait = runtime.waitExisting;
runtime.waitExisting = (input) => {
  waiting = true;
  log('wait');
  return wait(input);
};
const reply = runtime.replyExisting;
runtime.replyExisting = async (input) => {
  const out = await reply(input);
  const files = fs.readdirSync(path.join(root, 'state')).filter((x) => x.endsWith('.json'));
  if (files.length !== 1) throw Error('Missing local state');
  const saved = load(path.join(root, 'state', files[0]));
  if (saved.bindings[0].lastAnswer !== 'fixture-answer') throw Error('Reply not persisted');
  log('reply');
  return out;
};
const server = createServer({
  provider: 'codex',
  runtime,
  preflight: async () => ({ version: '0.0.0' }),
  requestSetup: async () => ({
    deviceOrigin: 'https://device.example',
    ownerOrigin: 'https://owner.example',
    provider: 'codex',
    workspace: root,
    alias: 'fixture',
    shareAnswers: true,
  }),
});
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  void (async () => {
    let x;
    try {
      x = JSON.parse(line);
      if (x.id === undefined) return;
      let result;
      if (x.method === 'initialize')
        result = {
          protocolVersion: x.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture', version: '1' },
        };
      else if (x.method === 'tools/list') result = { tools: server.tools };
      else if (x.method === 'tools/call') {
        try {
          const value = await server.call(x.params.name, x.params.arguments || {}, x.params);
          result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
        } catch (error) {
          log('error');
          result = { isError: true, content: [{ type: 'text', text: 'unavailable' }] };
        }
      } else if (x.method === 'ping') result = {};
      else {
        process.stdout.write(
          JSON.stringify({ jsonrpc: '2.0', id: x.id, error: { code: -32601, message: 'Method not found' } }) +
            '\n',
        );
        return;
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: x.id, result }) + '\n');
    } catch {
      process.exitCode = 1;
    }
  })();
});

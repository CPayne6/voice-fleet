'use strict';
const readline = require('node:readline');
const fs = require('node:fs');
const { createServer } = require('../../packages/fleet-connect/plugin-server.cjs');
const record = process.argv[2];
let owner,
  state = 'idle';
const log = (event, identity) => fs.appendFileSync(record, JSON.stringify({ event, identity }) + '\n');
const runtime = {
  status: () => ({ state }),
  linkExisting: async ({ localIdentity }) => {
    owner = localIdentity;
    state = 'linked';
    log('linked', owner);
  },
  waitExisting: async ({ localIdentity }) => {
    if (localIdentity !== owner) throw Error('wrong thread');
    log('wait', localIdentity);
    return { receipt: 'fixture-receipt', instruction: 'fixture-phone-instruction' };
  },
  replyExisting: async ({ localIdentity, receipt, answer }) => {
    if (localIdentity !== owner || receipt !== 'fixture-receipt' || answer !== 'fixture-answer')
      throw Error('wrong reply');
    log('reply', localIdentity);
    return { state: 'completed' };
  },
  connect: async () => {},
  disconnect: async () => {},
  close: async () => {},
};
const server = createServer({
  provider: 'codex',
  runtime,
  preflight: async () => ({ version: '0.0.0' }),
  requestSetup: async () => ({ provider: 'codex', shareAnswers: true }),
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
        } catch {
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

'use strict';

// Minimal ACP v1 stdio fixture. No network, tools or permission requests.
// https://agentclientprotocol.com/protocol/overview
const fs = require('node:fs');
const { createInterface } = require('node:readline');

const send = frame => console.log(JSON.stringify({ jsonrpc: '2.0', ...frame }));
let active;
let project;
const record = (kind, marker) => fs.appendFileSync('/home/node/trace',
  JSON.stringify({ kind, project, active, marker }) + '\n');

async function handle({ method, params, id }) {
  if (id === undefined || !method) return;
  const reply = result => send({ id, result });
  if (method === 'initialize') {
    return reply({ protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] });
  }
  if (method === 'session/new') {
    project = params.cwd;
    if (project !== '/home/node/child') throw Error('Not a fixture project');
    active = 'child-original';
    record('new');
    return reply({ sessionId: active });
  }
  if (method === 'session/prompt' || method === 'session/load') {
    record('unexpected');
    throw Error('Only a fresh, empty session is allowed');
  }
  send({ id, error: { code: -32601, message: 'Unsupported fixture method' } });
}

createInterface({ input: process.stdin }).on('line', line => {
  handle(JSON.parse(line)).catch(() => process.exit(1));
});

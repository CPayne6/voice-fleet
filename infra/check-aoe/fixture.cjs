'use strict';

// Minimal ACP v1 stdio fixture. No network, tools or permission requests.
// https://agentclientprotocol.com/protocol/overview
const fs = require('node:fs');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');

const send = frame => console.log(JSON.stringify({ jsonrpc: '2.0', ...frame }));
let active;
let project;
const record = (kind, marker) => fs.appendFileSync('/home/node/trace',
  JSON.stringify({ kind, project, active, marker }) + '\n');

async function handle({ method, params, id }) {
  if (id === undefined || !method) return;
  const reply = result => send({ id, result });
  if (method === 'initialize') {
    return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] });
  }
  if (method === 'session/new' || method === 'session/load') {
    project = params.cwd;
    if (!/^\/home\/node\/(manager|child)$/.test(project)) throw Error('Not a fixture project');
    const state = project + '/conversation';
    if (method === 'session/new') {
      active = project.split('/').pop() + '-' + (fs.existsSync(state) ? 'replacement' : 'original');
      fs.writeFileSync(state, active);
      record('new');
      return reply({ sessionId: active });
    }
    active = params.sessionId;
    if (fs.existsSync(project + '/reject') || fs.readFileSync(state, 'utf8') !== active) {
      record('rejected');
      return send({ id, error: { code: -32602, message: 'Fixture refused session/load' } });
    }
    record('loaded');
    return reply({});
  }
  if (method === 'session/prompt') {
    if (!active || params.sessionId !== active) throw Error('Unbound prompt');
    const marker = params.prompt.find(part => part.type === 'text')?.text;
    record('prompt', marker);
    if (marker === 'hold') {
      for (let i = 0; i < 200 && !fs.existsSync(project + '/release'); i++) await delay(50);
      if (!fs.existsSync(project + '/release')) throw Error('Timeout');
    }
    send({ method: 'session/update', params: { sessionId: active, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fixture acknowledged.' },
    } } });
    return reply({ stopReason: 'end_turn' });
  }
  send({ id, error: { code: -32601, message: 'Unsupported fixture method' } });
}

createInterface({ input: process.stdin }).on('line', line => {
  handle(JSON.parse(line)).catch(() => process.exit(1));
});

'use strict';

const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { createInterface } = require('node:readline');
const { VoiceRoom } = require('../apps/control/dist/voice-room');
const { connectorsFromSettings } = require('../apps/control/dist/connectors');
const { handleTranscript } = require('../apps/voice/dist/commands');
const { createAdapter } = require('../examples/http-adapter/adapter.cjs');
const { mockProvider } = require('../examples/http-adapter/fixture.cjs');

function backend(name, sessionId, state) {
  const token = randomBytes(32).toString('base64url');
  const grant = {
    accountId: name, grantId: 'demo',
    sessions: [{ sessionId, name: 'atlas', generation: 'original', allowFollowUp: true }],
  };
  const provider = mockProvider(grant, [sessionId]);
  const row = provider.rows.get(sessionId);
  row.state = state;
  const authenticate = value => value === token ? grant : null;
  const server = createServer(createAdapter({ authenticate, provider }));
  return {
    name, row, server, provider,
    async start() {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      return {
        name, driver: 'http', token, baseUrl: 'http://127.0.0.1:' + server.address().port,
        sessions: [{ id: sessionId, alias: 'atlas', allowFollowUp: true }],
      };
    },
  };
}

const help = [
  'Try these transcripts, one per line',
  '  list sessions on cloud',
  '  check session atlas on lab',
  '  tell session atlas on lab to review the tests',
  '  tell session atlas on cloud to check the login form',
  '/swap exchanges running and waiting states. /log shows deliveries. /help repeats this. /quit exits.',
].join('\n');

async function main() {
  if (process.env.NODE_USE_ENV_PROXY === '1' || process.execArgv.includes('--use-env-proxy') ||
      process.env.NODE_OPTIONS?.includes('--use-env-proxy')) {
    throw Error('Proxy mode unsupported');
  }
  const backends = [backend('cloud', 'cloud/atlas-17', 'running'), backend('lab', 'lab/atlas-42', 'waiting')];
  const states = () => console.log(backends.map(b => b.name + ' / atlas ' + b.row.state).join(' | '));
  const log = [];
  let reader;
  try {
    const connectors = [];
    for (const b of backends) connectors.push(await b.start());
    const room = new VoiceRoom({}, () => {}, false, undefined, connectorsFromSettings({ connectors }));
    const disabled = async () => 'Use a connector name. Local jobs are disabled in this simulation.';
    const transport = {
      status: disabled, queue: disabled, steer: disabled, listSessions: disabled,
      sessionStatus: disabled, steerSession: disabled, createSession: disabled,
      ...room.connectorVoiceControls(),
    };
    const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    reader = createInterface({ input: process.stdin, output: process.stdout, terminal, crlfDelay: Infinity });
    reader.on('SIGINT', () => reader.close());
    console.log('Voice Fleet typed simulation. No audio or code execution. Use sample text only. Deliveries are printed.');
    states();
    console.log(help);
    if (terminal) reader.prompt();
    for await (const line of reader) {
      const text = line.trim();
      if (text === '/quit') break;
      if (text === '/help') console.log(help);
      else if (text === '/log') console.log(log.join('\n') || 'No simulated deliveries.');
      else if (text === '/swap') {
        const [cloud, lab] = backends.map(b => b.row);
        [cloud.state, lab.state] = [lab.state, cloud.state];
        states();
      } else if (text) {
        const before = backends.map(b => b.provider.deliveries.length);
        const payload = Buffer.from(JSON.stringify({ type: 'transcript', text }));
        console.log(await handleTranscript(payload, transport));
        // Observe actual provider acceptance even if the client reports an error.
        for (const [index, b] of backends.entries()) {
          for (const { sessionId, message } of b.provider.deliveries.slice(before[index])) {
            const entry = JSON.stringify({ connector: b.name, sessionId, message });
            log.push('Delivered ' + (log.length + 1) + ' ' + entry);
            console.log(log.at(-1));
          }
        }
      }
      if (terminal) reader.prompt();
    }
  } finally {
    reader?.close();
    for (const { server } of backends) {
      server.close();
      server.closeAllConnections();
    }
  }
}

main().catch(() => {
  console.error('Simulation stopped. Check the build, loopback access and Node proxy settings.');
  process.exitCode = 1;
});

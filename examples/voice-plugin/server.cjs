'use strict';

const { timingSafeEqual } = require('node:crypto');
const { createServer } = require('node:http');

const host = '127.0.0.1';
const port = 3218;
const actions = {
  status: { target: 'fixture-agent-atlas', generation: 'fixture-atlas-v1', state: 'running' },
  health: { target: 'fixture-build-release', generation: 'fixture-release-v1', state: 'healthy' },
};

function credential(token) {
  if (typeof token !== 'string' || token.length < 16 || token.length > 256 ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid fixture credentials');
  return Buffer.from('Bearer ' + token);
}

function createFixture({ agentToken, buildToken }) {
  const auth = { status: credential(agentToken), health: credential(buildToken) };
  if (agentToken === buildToken) throw Error('Use a separate token per fixture');
  return createServer((req, res) => {
    function reply(status, data = {}) {
      res.writeHead(status, {
        'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close',
      });
      res.end(JSON.stringify(data));
    }
    if (req.headersDistinct.host?.length !== 1 ||
        req.headers.host !== host + ':' + req.socket.localPort || req.headersDistinct.origin) return reply(403);
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return reply(405);
    }
    const match = /^\/v1\/queries\/(status|health)\?([^#]+)$/.exec(req.url);
    if (!match) return reply(404);
    const [, action, query] = match;
    const offered = req.headersDistinct.authorization ?? [];
    const supplied = Buffer.from(offered.length === 1 ? offered[0] : '');
    if (supplied.length !== auth[action].length || !timingSafeEqual(supplied, auth[action])) return reply(401);
    const entries = [...new URLSearchParams(query)];
    if (entries.length !== 1 || entries[0][0] !== 'target') return reply(400);
    if (entries[0][1] !== actions[action].target) return reply(404);
    return reply(200, { action, ...actions[action] });
  });
}

if (require.main === module) {
  const server = createFixture({
    agentToken: process.env.VOICE_PLUGIN_AGENT_TOKEN,
    buildToken: process.env.VOICE_PLUGIN_BUILD_TOKEN,
  });
  server.listen(port, host, () => console.log('Simulated voice plugins on http://' + host + ':' + port));
}

module.exports = { createFixture };

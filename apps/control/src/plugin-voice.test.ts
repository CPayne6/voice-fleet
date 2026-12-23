import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { handleTranscript } from '@fleet/voice/dist/commands';
import { VoiceRoom } from './voice-room';
import type { JobStore } from './jobs';
import { LinkedPlugins, PluginRegistry } from './plugins';
import { PluginLinks } from './plugin-links';

test('voice discovery and read-only queries isolate two managers with the same session alias', async t => {
  const calls: string[] = [];
  let generation = 'first';
  let onRead = () => {};
  const server = createServer((req, res) => {
    calls.push(req.method+' '+req.url);
    const name = req.url?.split('/')[1];
    if (req.headers.authorization !== 'Bearer test-'+name) return res.writeHead(401).end();
    onRead();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      action: 'status', target: 'id-'+name, generation, state: name === 'work' ? 'running' : 'waiting',
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const { port } = server.address() as AddressInfo;
  const registry = new PluginRegistry({ plugins: ['work', 'home'].map(name => ({
    name, baseUrl: 'http://127.0.0.1:'+port+'/'+name, token: 'test-'+name,
    actions: [{ name: 'status', targets: [{ alias: 'atlas', id: 'id-'+name, generation }] }],
  })) });
  let fallback = 0;
  const local = async () => { fallback++; throw Error('Unexpected fallback'); };
  const rows = registry.catalog();
  const grants = new PluginLinks({ query: async () => ({ rows }) }, 'fixture', 'owner');
  const room = new VoiceRoom({ list: local } as unknown as JobStore, local, false, undefined, undefined,
    new LinkedPlugins(registry, grants));
  const ask = (text: string) => handleTranscript(Buffer.from(JSON.stringify({ type: 'transcript', text })), {
    queue: local, status: local, steer: local, ...room['pluginVoiceControls'](),
  });
  assert.equal(await ask('list plugins'), 'Plugins: work, home.');
  assert.match((await ask('describe plugin work'))!, /status for atlas/);
  assert.equal(await ask('describe plugin missing'), 'Unknown plugin.');
  for (const wrong of ['ask lab for status of atlas', 'ask work for approve of atlas', 'ask work for status of other']) {
    assert.equal(await ask(wrong), 'That plugin request is unavailable.');
  }
  assert.deepEqual(calls, []);
  assert.equal(await ask('Ask work for status of Atlas.'), 'atlas on work is running.');
  assert.equal(await ask('ask home for status of atlas'), 'atlas on home is waiting.');
  generation = 'replacement';
  assert.equal(await ask('ask home for status of atlas'), 'That plugin request is unavailable.');
  assert.deepEqual(calls, ['GET /work/v1/queries/status?target=id-work',
    'GET /home/v1/queries/status?target=id-home', 'GET /home/v1/queries/status?target=id-home']);
  generation = 'first';
  onRead = () => { rows.splice(0, 1); };
  assert.equal(await ask('ask work for status of atlas'), 'That plugin request is unavailable.');
  assert.equal(calls.length, 4);
  assert.equal(await ask('list plugins'), 'Plugins: home.');
  assert.equal(fallback, 0);
});

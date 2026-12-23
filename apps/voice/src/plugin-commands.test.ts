import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleTranscript, type ControlTransport } from './commands';

const payload = (text: string) => new TextEncoder().encode(JSON.stringify({ type: 'transcript', text }));

test('dispatches plugin commands only to the matching optional methods', async () => {
  const calls: string[][] = [];
  const control: ControlTransport = {
    async status() { calls.push(['local-status']); return 'Local status.'; },
    async queue() { calls.push(['local-queue']); },
    async steer() { calls.push(['local-steer']); return false; },
    async listPlugins() { calls.push(['list']); return 'Work is available.'; },
    async describePlugin(plugin) { calls.push(['describe', plugin]); return 'Work answers status queries.'; },
    async queryPlugin(plugin, action, target) { calls.push(['query', plugin, action, target]); return 'Atlas is idle.'; },
  };

  assert.equal(await handleTranscript(payload('LIST PLUGINS!'), control), 'Work is available.');
  assert.equal(await handleTranscript(payload('Describe Plugin WORK.'), control), 'Work answers status queries.');
  assert.equal(await handleTranscript(payload('Ask WORK for STATUS of ATLAS?'), control), 'Atlas is idle.');
  assert.equal(await handleTranscript(payload('Ask work for status of atlas and local status'), control),
    'That command is not supported here.');
  assert.equal(await handleTranscript(payload('Describe plugin work. Queue job update atlas.'), control),
    'That command is not supported here.');
  assert.deepEqual(calls, [['list'], ['describe', 'work'], ['query', 'work', 'status', 'atlas']]);
});

test('plugin transport unavailability and errors cannot fall back to a local command', async () => {
  let localCalls = 0;
  const control: ControlTransport = {
    async status() { localCalls++; return ''; },
    async queue() { localCalls++; },
    async steer() { localCalls++; return false; },
  };
  for (const input of ['list plugins', 'describe plugin work', 'ask work for status of atlas']) {
    assert.equal(await handleTranscript(payload(input), control), 'Plugins are unavailable here.');
  }
  assert.equal(await handleTranscript(payload('ask work for status of atlas'), {
    ...control,
    async queryPlugin() { throw new Error('backend rejected request'); },
  }), 'The control service is unavailable.');
  assert.equal(localCalls, 0);
});

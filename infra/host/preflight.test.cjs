'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('./preflight.cjs');

const base = {
  FLEET_IMAGE: 'ghcr.io/acme/fleet', POSTGRES_PASSWORD: 'a'.repeat(20),
  CF_ACCESS_TEAM: 'team', CF_ACCESS_AUD: 'audience', CF_ACCESS_OWNER: 'user@domain.test',
  FLEET_LAN_IP: '192.168.1.10', LIVEKIT_URL: 'wss://voice.domain.test',
  LIVEKIT_API_KEY: 'test_key', LIVEKIT_API_SECRET: 's'.repeat(32),
  WHISPER_MODEL_DIR: '/opt/models',
};
const addresses = ['192.168.1.10'];
const errors = changes => validate({ ...base, ...changes }, addresses);
const has = (list, key) => list.some(error => error.includes(key));

test('valid settings and defaults need no tunnel token', () => {
  assert.deepEqual(errors({}), []);
  assert.deepEqual(errors({ COMPOSE_PROFILES: '', TUNNEL_TOKEN: '', LIVEKIT_URL: 'wss://voice.private.domain.test' }), []);
  assert.deepEqual(errors({ COMPOSE_PROFILES: 'other' }), []);
});

test('tunnel token is required only when tunnel profile is active', () => {
  assert.ok(has(errors({ COMPOSE_PROFILES: 'other,tunnel' }), 'TUNNEL_TOKEN'));
  assert.ok(has(errors({ COMPOSE_PROFILES: '*' }), 'TUNNEL_TOKEN'));
  assert.ok(has(errors({ COMPOSE_PROFILES: 'tunnel', TUNNEL_TOKEN: '<token>' }), 'TUNNEL_TOKEN'));
  assert.deepEqual(errors({ COMPOSE_PROFILES: 'tunnel', TUNNEL_TOKEN: 'real-token-value' }), []);
});

test('voice URL requires an external secure origin', () => {
  for (const url of ['', 'http://voice.domain.test', 'wss://localhost', 'wss://voice.domain.test/path', 'wss://voice.domain.test?token=x']) {
    assert.ok(has(errors({ LIVEKIT_URL: url }), 'LIVEKIT_URL'), `accepted ${url}`);
  }
  assert.deepEqual(errors({ LIVEKIT_URL: 'wss://voice.domain.test:443' }), []);
});

test('LAN IP must be one of the local non-loopback addresses', () => {
  assert.ok(has(errors({ FLEET_LAN_IP: '192.168.1.11' }), 'FLEET_LAN_IP'));
  assert.ok(has(errors({ FLEET_LAN_IP: '' }), 'FLEET_LAN_IP'));
});

test('wake phrase permits the default and custom text but rejects whitespace and newlines', () => {
  assert.deepEqual(errors({ FLEET_WAKE_PHRASE: 'Computer' }), []);
  assert.deepEqual(errors({ FLEET_WAKE_PHRASE: '' }), []);
  assert.ok(has(errors({ FLEET_WAKE_PHRASE: '  ' }), 'FLEET_WAKE_PHRASE'));
  assert.ok(has(errors({ FLEET_WAKE_PHRASE: 'Fleet\ncommand' }), 'FLEET_WAKE_PHRASE'));
});

test('model directory must be an absolute path without a colon', () => {
  assert.ok(has(errors({ WHISPER_MODEL_DIR: 'models' }), 'WHISPER_MODEL_DIR'));
  assert.ok(has(errors({ WHISPER_MODEL_DIR: '/opt/models:other' }), 'WHISPER_MODEL_DIR'));
  assert.ok(has(errors({ WHISPER_MODEL_DIR: '' }), 'WHISPER_MODEL_DIR'));
});


test('Kokoro is opt-in with validated settings and pinned model files', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
  const { verifyKokoroModels } = require('./preflight.cjs');
  assert.deepEqual(errors({ FLEET_KOKORO_ENABLED: '1', FLEET_KOKORO_MODEL_DIR: '/opt/kokoro', FLEET_KOKORO_THREADS: '4' }), []);
  assert.ok(has(errors({ FLEET_KOKORO_ENABLED: '1' }), 'FLEET_KOKORO_MODEL_DIR'));
  assert.ok(has(errors({ FLEET_KOKORO_ENABLED: 'yes' }), 'FLEET_KOKORO_ENABLED'));
  assert.ok(has(errors({ FLEET_KOKORO_THREADS: '9' }), 'FLEET_KOKORO_THREADS'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoro-model-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const expected = { 'model': crypto.createHash('sha256').update('fixture').digest('hex') };
  assert.equal(await verifyKokoroModels(root, expected), false);
  fs.writeFileSync(path.join(root, 'model'), 'fixture');
  assert.equal(await verifyKokoroModels(root, expected), true);
  fs.writeFileSync(path.join(root, 'model'), 'different');
  assert.equal(await verifyKokoroModels(root, expected), false);
});

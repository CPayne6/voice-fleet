'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readiness } = require('./readiness.cjs');

const rows = ['db', 'control', 'livekit', 'whisper'].map(Service => ({
  Service, State: 'running', Health: Service === 'db' ? 'healthy' : '',
}));
const image = 'sha256:' + 'a'.repeat(64);
function fixture(overrides = {}) {
  const commands = [];
  const deps = {
    environment: {},
    run: (file, args, options) => {
      commands.push([file, args]);
      assert.deepEqual(options.stdio.slice(1), ['pipe', 'pipe']);
      if (args.includes('ps')) return rows.map(row => JSON.stringify(row)).join('\n');
      if (args.includes('exec')) assert.equal(options.input, 'voice probe source');
      return '';
    },
    fetchControl: async () => ({ ok: true, json: async () => ({ status: 'ok', simulation: false }) }),
    read: file => file.endsWith('voice-ready.cjs') ? 'voice probe source' : '',
    ...overrides,
  };
  return { deps, commands };
}

test('core checks use Compose status, DB-backed HTTP health and the bundled voice probe', async () => {
  const { deps, commands } = fixture();
  const results = await readiness({}, deps);
  assert.equal(results.length, 7);
  assert.ok(results.every(result => result.ok));
  assert.deepEqual(commands.map(([file]) => file), ['docker', 'docker']);
});

test('unhealthy or missing services fail and simulation cannot pass control health', async () => {
  const { deps } = fixture({
    run: (_, args) => {
      assert.ok(args.includes('ps'));
      return JSON.stringify(rows.filter(row => row.Service !== 'whisper').map(row =>
        row.Service === 'db' ? { ...row, Health: 'unhealthy' } : row));
    },
    fetchControl: async () => ({ ok: true, json: async () => ({ status: 'ok', simulation: true }) }),
    read: () => 'COMPOSE_PROFILES=tunnel',
  });
  const results = await readiness({}, deps);
  assert.deepEqual(results.filter(result => !result.ok).map(result => result.label),
    ['Compose db', 'Compose whisper', 'Compose tunnel', 'Control HTTP health with PostgreSQL']);
  assert.ok(results.every(result => !result.label.includes('synthetic')));
});

test('gateway opt-in checks the runner and uses its rootless socket and provider settings', async () => {
  const { deps, commands } = fixture({
    read: file => file === '/etc/voice-fleet/runner.env' ? [
      'PGPASSWORD=private-example-password', 'FLEET_WORKER_MODE=codex',
      'FLEET_REPOSITORY=https://github.com/example/project', 'FLEET_BASE=main',
      'FLEET_WORKER_IMAGE=' + image, 'FLEET_WORKER_NETWORK=internal-workers',
      'DOCKER_HOST=unix:///run/user/1234/docker.sock',
    ].join('\n') : file.endsWith('voice-ready.cjs') ? 'voice probe source' : '',
    inspect: (host, type, name) => {
      assert.equal(host, 'unix:///run/user/1234/docker.sock');
      if (type === 'image') return { Id: image };
      if (type === 'network') return { Name: name, Internal: true };
      return { healthy: true, providers: ['codex'] };
    },
  });
  const results = await readiness({ gateway: true }, deps);
  assert.ok(results.every(result => result.ok));
  assert.deepEqual(commands.at(-1), ['systemctl', ['is-active', '--quiet', 'voice-fleet-runner.service']]);
  deps.inspect = () => { throw new Error('private settings and subprocess output'); };
  assert.deepEqual((await readiness({ gateway: true }, deps)).filter(result => !result.ok), [
    { label: 'Runner provider image, internal Docker network and healthy gateway', ok: false },
  ]);
});

test('runner opt-in reports an inactive service without reading the runner environment', async () => {
  const { deps } = fixture();
  const run = deps.run;
  deps.run = (file, args, opts) => {
    if (file === 'systemctl') throw new Error('private journal details');
    return run(file, args, opts);
  };
  const results = await readiness({ runner: true }, deps);
  assert.deepEqual(results.filter(result => !result.ok), [
    { label: 'voice-fleet-runner systemd service active', ok: false },
  ]);
});

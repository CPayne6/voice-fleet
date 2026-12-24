'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { parseEnv } = require('node:util');
const { composeInvocation } = require('./compose.cjs');

const inheritedOverrides = {
  COMPOSE_FILE: 'other.yaml',
  COMPOSE_PROFILES: '*',
  COMPOSE_ENV_FILES: 'other.env',
  TUNNEL_TOKEN: 'untrusted-export',
  FLEET_LAN_IP: '0.0.0.0',
  LIVEKIT_URL: 'wss://different.invalid',
  CF_ACCESS_TEAM: 'different',
  CF_ACCESS_AUD: 'different',
  CF_ACCESS_OWNER: 'different@example.invalid',
  WHISPER_MODEL_DIR: '/tmp/unverified',
};

test('installer uses only the private file for Fleet settings and tunnel opt-in', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const host = path.join(root, 'infra', 'host');
  fs.mkdirSync(host, { recursive: true });
  for (const file of ['install.sh', 'compose.cjs']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(host, file));
  }
  fs.writeFileSync(path.join(root, 'REVISION'), 'a'.repeat(40) + '\n');
  // Stub the host and model checks and never call real Docker or curl.
  fs.writeFileSync(path.join(host, 'preflight.cjs'), '');
  fs.writeFileSync(path.join(host, 'voice-ready.cjs'), '');
  fs.writeFileSync(path.join(root, 'fixture.bash'), 'curl() { return 0; }\ndocker() { [[ $1 == build ]]; }\n');
  fs.writeFileSync(path.join(root, 'fixture.cjs'), `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
require('node:child_process').spawnSync = (exe, args, options) => {
  assert.equal(exe, 'docker');
  assert.deepEqual(args.slice(0, 9), ['compose', '--env-file', path.join(process.cwd(), '.env'),
    '-f', 'compose.yaml', '-f', 'compose.voice.yaml', '-f', 'compose.runner.yaml']);
  for (const key of ${JSON.stringify(Object.keys(inheritedOverrides))}) {
    assert.equal(options.env[key], undefined, 'Unexpected inherited ' + key);
  }
  assert.equal(options.env.COMPOSE_PROJECT_NAME, 'fleet-fixture');
  const env = parseEnv(fs.readFileSync(args[2], 'utf8'));
  assert.equal(env.COMPOSE_PROFILES, process.env.EXPECTED_PROFILE);
  assert.equal(env.TUNNEL_TOKEN, process.env.EXPECTED_TOKEN);
  const opted = env.FLEET_KOKORO_ENABLED === '1';
  if (opted) assert.deepEqual(args.slice(9, 11), ['-f', 'compose.kokoro.yaml']);
  const command = args[opted ? 11 : 9];
  if (opted && command === 'up') assert.ok(args.includes('--no-build'));
  fs.appendFileSync('docker.log', command + '\\n');
  return { status: 0 };
};
`);

  const settingsFile = path.join(root, '.env');
  function run(expectedProfile, expectedToken) {
    const result = spawnSync('bash', ['infra/host/install.sh'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        BASH_ENV: './fixture.bash',
        NODE_OPTIONS: '--require ./fixture.cjs',
        ...inheritedOverrides,
        COMPOSE_PROJECT_NAME: 'fleet-fixture',
        EXPECTED_PROFILE: expectedProfile,
        EXPECTED_TOKEN: expectedToken,
      },
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  }

  run('', '');
  const generated = fs.readFileSync(settingsFile, 'utf8');
  assert.equal(parseEnv(generated).COMPOSE_PROFILES, '');
  assert.equal(parseEnv(generated).TUNNEL_TOKEN, '');
  assert.equal(fs.existsSync(path.join(root, 'docker.log')), false);

  run('', '');
  fs.writeFileSync(settingsFile, generated
    .replace(/^COMPOSE_PROFILES=$/m, 'COMPOSE_PROFILES=tunnel')
    .replace(/^TUNNEL_TOKEN=$/m, 'TUNNEL_TOKEN=fixture-token'));
  run('tunnel', 'fixture-token');
  assert.equal(fs.readFileSync(path.join(root, 'docker.log'), 'utf8'), 'up\nexec\nup\nexec\n');
  fs.appendFileSync(settingsFile, 'FLEET_KOKORO_ENABLED=1\nFLEET_KOKORO_MODEL_DIR=/fixture\n');
  run('tunnel', 'fixture-token');
  assert.equal(fs.readFileSync(path.join(root, 'docker.log'), 'utf8'), 'up\nexec\nup\nexec\nup\nexec\n');
});

test('Compose renders the validated private settings despite inherited overrides', {
  skip: process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true',
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-compose-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of ['compose.yaml', 'compose.voice.yaml', 'compose.runner.yaml']) {
    fs.copyFileSync(path.join(__dirname, '..', '..', file), path.join(root, file));
  }
  fs.writeFileSync(path.join(root, '.env'), [
    'FLEET_IMAGE=fleet-fixture', 'POSTGRES_PASSWORD=fixture-password',
    'CF_ACCESS_TEAM=fixture', 'CF_ACCESS_AUD=fixture-audience', 'CF_ACCESS_OWNER=owner@example.invalid',
    'COMPOSE_PROFILES=', 'TUNNEL_TOKEN=', 'FLEET_LAN_IP=192.0.2.15',
    'LIVEKIT_URL=wss://voice.private.example.invalid', 'LIVEKIT_API_KEY=fixture',
    'LIVEKIT_API_SECRET=fixture-shared-secret', 'WHISPER_MODEL_DIR=/opt/fixture-models',
  ].join('\n'), { mode: 0o600 });
  const { args, options } = composeInvocation(root, ['config', '--format', 'json'],
    { ...process.env, ...inheritedOverrides, COMPOSE_PROJECT_NAME: 'fleet-fixture' });
  const result = spawnSync('docker', args, { ...options, encoding: 'utf8', timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const { name, services } = JSON.parse(result.stdout);
  assert.equal(name, 'fleet-fixture');
  assert.equal(services.tunnel, undefined);
  assert.equal(services.control.environment.LIVEKIT_URL, 'wss://voice.private.example.invalid');
  assert.equal(services.control.environment.CF_ACCESS_OWNER, 'owner@example.invalid');
  assert.equal(services.control.ports[0].host_ip, '127.0.0.1');
  assert.ok(services.livekit.ports.length === 3 && services.livekit.ports.every(p => p.host_ip === '192.0.2.15'));
  assert.equal(services.whisper.volumes[0].source, '/opt/fixture-models');
});


test('Compose overlay selection comes only from the private settings file', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-overlay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, '.env'), 'FLEET_KOKORO_ENABLED=1\nFLEET_KOKORO_MODEL_DIR=/model\n');
  const enabled = composeInvocation(root, ['config', '--quiet'], { FLEET_KOKORO_ENABLED: '0' });
  assert.ok(enabled.args.includes('compose.kokoro.yaml'));
  assert.equal(enabled.options.env.FLEET_KOKORO_ENABLED, undefined);
  fs.writeFileSync(path.join(root, '.env'), 'FLEET_KOKORO_ENABLED=0\n');
  assert.ok(!composeInvocation(root, ['config']).args.includes('compose.kokoro.yaml'));
  fs.writeFileSync(path.join(root, '.env'), 'FLEET_KOKORO_ENABLED=invalid\n');
  assert.throws(() => composeInvocation(root, ['config']), /must be 0 or 1/);
});

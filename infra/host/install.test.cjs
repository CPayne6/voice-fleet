'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { parseEnv } = require('node:util');

test('installer uses the private file for tunnel selection, with opt-in only from that file', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const host = path.join(root, 'infra', 'host');
  fs.mkdirSync(host, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'install.sh'), path.join(host, 'install.sh'));
  fs.writeFileSync(path.join(root, 'REVISION'), 'a'.repeat(40) + '\n');
  // Stub the host and model checks and never call real Docker or curl.
  fs.writeFileSync(path.join(host, 'preflight.cjs'), '');
  fs.writeFileSync(path.join(host, 'voice-ready.cjs'), '');
  fs.writeFileSync(path.join(root, 'fixture.bash'), [
    'curl() { return 0; }',
    'docker() {',
    '  if [[ $1 == build ]]; then return 0; fi',
    '  [[ $1 == compose && $2 == --env-file && $3 == .env ]] || return 1',
    '  [[ $COMPOSE_PROFILES == "$EXPECTED_PROFILE" && $TUNNEL_TOKEN == "$EXPECTED_TOKEN" ]] || return 1',
    '  printf "%s\\n" "${10}" >> docker.log',
    '}',
  ].join('\n'));

  const settingsFile = path.join(root, '.env');
  function run(expectedProfile, expectedToken) {
    const result = spawnSync('bash', ['infra/host/install.sh'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        BASH_ENV: './fixture.bash',
        COMPOSE_PROFILES: '*',
        TUNNEL_TOKEN: 'untrusted-export',
        COMPOSE_ENV_FILES: 'other.env',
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
});

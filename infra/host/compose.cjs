'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {parseEnv} = require('node:util');
const { spawnSync } = require('node:child_process');

const composeFiles = ['compose.yaml', 'compose.voice.yaml', 'compose.runner.yaml'];
const inherited = [
  'PATH', 'HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'SSH_AUTH_SOCK',
  'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH',
  'COMPOSE_PROJECT_NAME',
];

function selectedFiles(dir) {
  let settings;
  try {
    settings = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [...composeFiles];
    throw Error('Cannot read Compose settings');
  }
  const enabled = settings.FLEET_KOKORO_ENABLED ?? '';
  if (!['', '0', '1'].includes(enabled)) throw Error('FLEET_KOKORO_ENABLED must be 0 or 1');
  return enabled === '1' ? [...composeFiles, 'compose.kokoro.yaml'] : [...composeFiles];
}
function composeInvocation(dir, command, environment = process.env) {
  const env = Object.fromEntries(inherited.filter(key => environment[key] !== undefined)
    .map(key => [key, environment[key]]));
  // Fleet settings come from the same private file in preflight and at startup.
  return {
    args: ['compose', '--env-file', path.join(dir, '.env'),
      ...selectedFiles(dir).flatMap(file => ['-f', file]), ...command],
    options: { cwd: dir, env },
  };
}

module.exports = { composeFiles, selectedFiles, composeInvocation };

if (require.main === module) {
  const command = process.argv.slice(2);
  let releaseImageId;
  if (command[0] === '--release-image-id') {
    releaseImageId = command.splice(0, 2)[1];
    if (!/^sha256:[0-9a-f]{64}$/.test(releaseImageId ?? '') || command[0] !== 'up') {
      console.error('A SHA-256 image ID and the Compose up command are required');
      process.exit(2);
    }
  }
  const { args, options } = composeInvocation(process.cwd(), command);
  // The updater explicitly supplies the alias it just tagged for activation or recovery.
  if (releaseImageId) {
    options.env.FLEET_IMAGE = 'voice-fleet-release';
    options.env.FLEET_TAG = releaseImageId.slice('sha256:'.length);
  }
  const result = spawnSync('docker', args, { ...options, stdio: 'inherit' });
  if (result.error) console.error('Could not run Docker Compose');
  process.exitCode = result.status ?? 1;
}

'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const composeFiles = ['compose.yaml', 'compose.voice.yaml', 'compose.runner.yaml'];
const inherited = [
  'PATH', 'HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'SSH_AUTH_SOCK',
  'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH',
  'COMPOSE_PROJECT_NAME',
];

function composeInvocation(dir, command, environment = process.env) {
  const env = Object.fromEntries(inherited.filter(key => environment[key] !== undefined)
    .map(key => [key, environment[key]]));
  // Fleet settings come from the same private file in preflight and at startup.
  return {
    args: ['compose', '--env-file', path.join(dir, '.env'),
      ...composeFiles.flatMap(file => ['-f', file]), ...command],
    options: { cwd: dir, env },
  };
}

module.exports = { composeFiles, composeInvocation };

if (require.main === module) {
  const { args, options } = composeInvocation(process.cwd(), process.argv.slice(2));
  const result = spawnSync('docker', args, { ...options, stdio: 'inherit' });
  if (result.error) console.error('Could not run Docker Compose');
  process.exitCode = result.status ?? 1;
}

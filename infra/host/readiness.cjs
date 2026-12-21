'use strict';
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { settings, inspectDocker } = require('./runner.cjs');

const compose = ['compose', '-f', 'compose.yaml', '-f', 'compose.voice.yaml', '-f', 'compose.runner.yaml'];

function composeRows(output) {
  const data = output.trim();
  if (!data) return [];
  return data.startsWith('[') ? JSON.parse(data) : data.split('\n').map(line => JSON.parse(line));
}

async function readiness({ runner = false, gateway = false } = {}, {
  run = execFileSync, fetchControl = fetch, read = fs.readFileSync, inspect = inspectDocker, environment = process.env,
} = {}) {
  const results = [];
  const probe = async (label, check) => {
    let ok = false;
    try { ok = Boolean(await check()); } catch { /* Child output and config must stay private. */ }
    results.push({ label, ok });
    return ok;
  };
  const command = (file, args, options) => run(file, args, {
    timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options,
  });

  let rows;
  const composeOk = await probe('Docker Compose service status', () => {
    rows = composeRows(command('docker', [...compose, 'ps', '--all', '--format', 'json']));
    return Array.isArray(rows);
  });

  const running = (service, healthy = false) => {
    const instances = rows.filter(row => row.Service === service);
    return instances.length === 1 && instances[0].State === 'running' && (healthy ? instances[0].Health === 'healthy' :
      !instances[0].Health || instances[0].Health === 'healthy');
  };
  if (composeOk) {
    for (const service of ['db', 'control', 'livekit', 'whisper']) {
      await probe('Compose ' + service, () => running(service, service === 'db'));
    }
    let profiles = environment.COMPOSE_PROFILES;
    try {
      if (profiles === undefined) profiles = parseEnv(read('.env', 'utf8')).COMPOSE_PROFILES;
    } catch (error) {
      if (error.code !== 'ENOENT') await probe('Read Compose profiles', () => false);
    }
    if (rows.some(row => row.Service === 'tunnel') ||
      profiles?.split(',').some(profile => ['tunnel', '*'].includes(profile.trim()))) {
      await probe('Compose tunnel', () => running('tunnel'));
    }
  }

  await probe('Control HTTP health with PostgreSQL', async () => {
    const response = await fetchControl('http://127.0.0.1:3210/health', {
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body.status === 'ok' && body.simulation === false;
  });
  if (composeOk && ['control', 'livekit', 'whisper'].every(service => running(service))) {
    await probe('Internal LiveKit signaling and synthetic Whisper inference', () => {
      command('docker', [...compose, 'exec', '-T', 'control', 'node', '-'], {
        input: read(path.join(__dirname, 'voice-ready.cjs')), timeout: 45000,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return true;
    });
  }

  if (runner || gateway) {
    await probe('voice-fleet-runner systemd service active', () => {
      command('systemctl', ['is-active', '--quiet', 'voice-fleet-runner.service']);
      return true;
    });
  }
  if (gateway) {
    await probe('Runner provider image, internal Docker network and healthy gateway', () => {
      const env = parseEnv(read('/etc/voice-fleet/runner.env', 'utf8'));
      const mode = env.FLEET_WORKER_MODE;
      if (!['claude', 'codex'].includes(mode) || !env.DOCKER_HOST?.startsWith('unix://')) return false;
      settings(env.PGPASSWORD, [mode, env.FLEET_REPOSITORY, env.FLEET_BASE, env.FLEET_WORKER_IMAGE,
        env.FLEET_WORKER_NETWORK, env.DOCKER_HOST.slice('unix://'.length)], inspect, env);
      return true;
    });
  }
  return results;
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node infra/host/readiness.cjs [--runner] [--gateway]\nRun from the Linux installation directory. --gateway includes --runner.');
    return 0;
  }
  if (args.some(arg => !['--runner', '--gateway'].includes(arg))) {
    console.error('Unknown arguments. Use --help.');
    return 2;
  }
  if (process.platform !== 'linux' || typeof parseEnv !== 'function') {
    console.error('FAIL: Linux and Node.js 22.17 or newer required');
    return 1;
  }
  const results = await readiness({ runner: args.includes('--runner'), gateway: args.includes('--gateway') });
  for (const { label, ok } of results) console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`);
  return results.every(result => result.ok) ? 0 : 1;
}

module.exports = { readiness };
if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(() => {
    console.error('FAIL: Readiness check could not complete');
    process.exitCode = 1;
  });
}

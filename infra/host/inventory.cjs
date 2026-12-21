'use strict';
const { execFileSync } = require('node:child_process');
const { hostChecks } = require('./preflight.cjs');

const PORTS = [
  ['3210/tcp', 'Control'],
  ['55432/tcp', 'PostgreSQL runner binding'],
  ['7880/tcp', 'LiveKit signaling'],
  ['7881/tcp', 'LiveKit TCP media'],
  ['7882/udp', 'LiveKit UDP media'],
];
const REQUIRED_TOOLS = ['bash', 'curl', 'git', 'tar', 'sha256sum'];
const LINUX_X64_ENGINE = /^(?:x86_64|amd64)$/;
const UNIX_ENDPOINT = /^unix:\/\/\/[^\r\n]+$/;

function lines(output) {
  return output ? output.split(/\r?\n/) : [];
}

function requirePort(port) {
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw Error('Invalid port');
  return Number(port);
}

function listeners(output) {
  return lines(output).map(line => {
    const [protocol, , , , address] = line.trim().split(/\s+/);
    if (!['tcp', 'udp'].includes(protocol) || !address?.includes(':')) throw Error('Invalid listener');
    return requirePort(address.slice(address.lastIndexOf(':') + 1)) + '/' + protocol;
  });
}

function inspectPorts(docker, list, inspect, format, decode) {
  const ids = lines(docker(list));
  if (!ids.every(id => /^[a-z0-9]+$/.test(id))) throw Error('Invalid Docker ID');
  if (!ids.length) return [];
  const rows = lines(docker([...inspect, '--format', format, ...ids]));
  if (rows.length !== ids.length) throw Error('Incomplete Docker inspection');
  return rows.flatMap(row => decode(JSON.parse(row)));
}

function containerPorts(ports) {
  return Object.entries(ports || {}).flatMap(([key, bindings]) => {
    const [, protocol] = key.split('/');
    if (!['tcp', 'udp', 'sctp'].includes(protocol)) throw Error('Invalid container port');
    return (bindings || []).map(({ HostPort }) => requirePort(HostPort) + '/' + protocol);
  });
}

function swarmPorts(ports) {
  return (ports || []).flatMap(({ PublishedPort, Protocol }) => {
    if (!['tcp', 'udp', 'sctp'].includes(Protocol)) throw Error('Invalid service port');
    // An unallocated dynamic port can appear in the desired spec as zero.
    return PublishedPort === 0 || PublishedPort === undefined ? [] :
      [requirePort(PublishedPort) + '/' + Protocol];
  });
}

function inventory({
  run = execFileSync,
  platform = process.platform,
  arch = process.arch,
  nodeVersion = process.versions.node,
  environment = process.env,
} = {}) {
  const results = [];
  const record = (status, label) => results.push({ status, label });
  const attempt = operation => {
    try { return operation(); } catch { return null; }
  };
  const command = (file, args, env = environment) => run(file, args, {
    env, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

  for (const { ok, label } of hostChecks({ platform, arch, nodeVersion })) {
    record(ok ? 'PASS' : 'FAIL', label);
  }
  if (platform !== 'linux') return results;
  for (const tool of REQUIRED_TOOLS) {
    record(attempt(() => command(tool, ['--version'])) === null ? 'FAIL' : 'PASS', tool + ' available');
  }

  const cli = attempt(() => command('docker', ['--version'])) !== null;
  record(cli ? 'PASS' : 'FAIL', 'Docker CLI available');
  if (cli) {
    const version = attempt(() => command('docker', ['compose', 'version', '--short']));
    const compatible = version && /^v?(?:[2-9]|[1-9]\d+)\./.test(version);
    record(compatible ? 'PASS' : 'FAIL', 'Docker Compose v2 or newer available');
  }

  const local = attempt(() => listeners(command('ss', ['-H', '-lntu'])));
  record(local === null ? 'UNKNOWN' : 'PASS', 'Local TCP listeners and UDP sockets inspected');
  let containers = null;
  let services = null;
  const endpoint = cli ? attempt(() => {
    if (!environment.DOCKER_CONTEXT && environment.DOCKER_HOST) return environment.DOCKER_HOST.trim();
    const context = environment.DOCKER_CONTEXT ? ['--', environment.DOCKER_CONTEXT] : [];
    return command('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', ...context]);
  }) : null;

  if (endpoint && UNIX_ENDPOINT.test(endpoint)) {
    record('PASS', 'Selected Docker endpoint uses a Unix socket');
    const daemonEnv = { ...environment };
    delete daemonEnv.DOCKER_CONTEXT;
    delete daemonEnv.DOCKER_HOST;
    const docker = args => command('docker', ['--host', endpoint, ...args], daemonEnv);
    const info = attempt(() => docker(['info', '--format',
      '{{.OSType}} {{.Architecture}} {{.Swarm.LocalNodeState}} {{.Swarm.ControlAvailable}}']).split(/\s+/));
    if (info?.length === 4) {
      const [os, cpu, swarm, control] = info;
      record(os === 'linux' && LINUX_X64_ENGINE.test(cpu) ? 'PASS' : 'FAIL', 'Docker engine reports Linux x86-64');
      containers = attempt(() => inspectPorts(docker, ['ps', '--quiet'],
        ['inspect', '--type', 'container'], '{{json .NetworkSettings.Ports}}', containerPorts));
      if (swarm === 'inactive') {
        record('INFO', 'Docker Swarm inactive on the selected engine');
        services = [];
      } else if (swarm === 'active' && control === 'true') {
        record('INFO', 'Docker Swarm active on a manager');
        const portFormat = '{{with .Spec.EndpointSpec}}{{json .Ports}}{{else}}null{{end}}';
        services = attempt(() => inspectPorts(docker, ['service', 'ls', '--quiet'], ['service', 'inspect'],
          '[' + portFormat + ',{{json .Endpoint.Ports}}]', ports => ports.flatMap(swarmPorts)));
      } else {
        record('UNKNOWN', swarm === 'active' && control === 'false'
          ? 'Docker Swarm active on a worker; service reservations require a manager'
          : 'Docker Swarm state or management access could not be verified');
      }
    } else {
      record('UNKNOWN', 'Docker engine and Swarm unavailable through the selected Unix socket');
    }
  } else {
    record('UNKNOWN', endpoint
      ? 'Selected Docker endpoint is non-Unix; engine and Swarm checks skipped'
      : 'Selected Docker endpoint could not be verified');
  }

  const sources = [
    ['local sockets', local], ['Docker containers', containers], ['Swarm services', services],
  ];
  for (const [port, service] of PORTS) {
    const label = service + ' ' + port;
    const reservations = sources.filter(([, ports]) => ports?.includes(port)).map(([source]) => source);
    if (reservations.length) {
      record('REVIEW', label + ' observed in ' + reservations.join(', '));
    } else if (sources.some(([, ports]) => ports === null)) {
      record('UNKNOWN', label + ' reservation check incomplete');
    } else {
      record('PASS', label + ' absent from inspected reservations');
    }
  }
  return results;
}

function exitCode(results) {
  if (results.some(result => ['FAIL', 'REVIEW'].includes(result.status))) return 1;
  return results.some(result => result.status === 'UNKNOWN') ? 2 : 0;
}

module.exports = { inventory, exitCode };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node infra/host/inventory.cjs\nRead-only Linux inventory. No server settings required.');
  } else if (args.length) {
    console.error('Unknown arguments. Use --help.');
    process.exitCode = 2;
  } else {
    try {
      const results = inventory();
      for (const { status, label } of results) console.log(status + ': ' + label);
      process.exitCode = exitCode(results);
    } catch {
      console.error('UNKNOWN: Host inventory could not complete');
      process.exitCode = 2;
    }
  }
}

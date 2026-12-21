'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { inventory, exitCode } = require('./inventory.cjs');

function fixture(overrides = {}) {
  const calls = [];
  const run = (file, args, options) => {
    calls.push([file, args, options.env]);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    const key = file !== 'docker' ? file : args[0] === '--host'
      ? args.slice(2).slice(0, args[2] === 'service' ? 2 : 1).join(' ')
      : args[0];
    if (Object.hasOwn(overrides, key)) {
      if (overrides[key] instanceof Error) throw overrides[key];
      return overrides[key];
    }
    switch (key) {
      case 'ss': return '';
      case 'compose': return '2.40.0';
      case 'context': return 'unix:///var/run/docker.sock';
      case 'info': return 'linux x86_64 inactive false';
      case 'ps': return '';
      default:
        assert.deepEqual(args, ['--version']);
        return 'available';
    }
  };
  return { calls, run };
}

const linux = { platform: 'linux', arch: 'x64', nodeVersion: '22.17.0', environment: {} };
const resultsWith = results => Object.fromEntries(results.map(({ label, status }) => [label, status]));
const portKeys = results => results.filter(({ label }) => /\d+\/(?:tcp|udp) /.test(label));

test('standalone Linux with local Docker can inspect all five host ports without settings', () => {
  const { run, calls } = fixture();
  const results = inventory({ ...linux, run });
  assert.equal(exitCode(results), 0);
  assert.equal(portKeys(results).length, 5);
  assert.ok(portKeys(results).every(result => result.status === 'PASS'));
  assert.ok(calls.every(([, args]) => !args.includes('.env')));
  assert.ok(calls.every(([, args]) => !args.includes('service')));
});

test('manager checks both requested and allocated Swarm reservations alongside network sockets and container ports', () => {
  const { run, calls } = fixture({
    info: 'linux amd64 active true',
    ss: 'tcp LISTEN 0 128 127.0.0.1:3210 0.0.0.0:*\nudp UNCONN 0 0 [::]:7882 [::]:*',
    ps: 'abcd1234',
    inspect: '{"5432/tcp":[{"HostIP":"192.0.2.3","HostPort":"55432"}],"7880/tcp":null}',
    'service ls': 'swarmsvc123',
    'service inspect': '[[{"Protocol":"tcp","PublishedPort":7881}],[{"Protocol":"tcp","PublishedPort":7880}]]',
  });
  const results = inventory({ ...linux, run });
  assert.equal(exitCode(results), 1);
  assert.deepEqual(resultsWith(portKeys(results)), {
    'Control 3210/tcp observed in local sockets': 'REVIEW',
    'PostgreSQL runner binding 55432/tcp observed in Docker containers': 'REVIEW',
    'LiveKit signaling 7880/tcp observed in Swarm services': 'REVIEW',
    'LiveKit TCP media 7881/tcp observed in Swarm services': 'REVIEW',
    'LiveKit UDP media 7882/udp observed in local sockets': 'REVIEW',
  });
  assert.ok(calls.some(([, args]) => args.includes('swarmsvc123')));
  assert.doesNotMatch(JSON.stringify(results), /192\.0\.2\.3|127\.0\.0\.1|swarmsvc123|abcd1234/);
});

test('Swarm worker cannot clear service ports and does not query manager-only endpoints', () => {
  const { run, calls } = fixture({ info: 'linux x86_64 active false' });
  const results = inventory({ ...linux, run });
  assert.equal(exitCode(results), 2);
  assert.equal(resultsWith(results)['Docker Swarm active on a worker; service reservations require a manager'], 'UNKNOWN');
  assert.ok(portKeys(results).every(result => result.status === 'UNKNOWN'));
  assert.ok(calls.every(([, args]) => !args.includes('service')));
});

test('an explicit context overrides DOCKER_HOST, and a remote context is never contacted', () => {
  const { run, calls } = fixture({ context: 'ssh://private@host.example.invalid' });
  const results = inventory({
    ...linux, run, environment: { DOCKER_CONTEXT: 'private-context', DOCKER_HOST: 'unix:///run/docker.sock' },
  });
  assert.equal(exitCode(results), 2);
  assert.ok(calls.some(([, args]) => args.at(-1) === 'private-context'));
  assert.ok(calls.every(([, args]) => !args.includes('--host')));
  assert.doesNotMatch(JSON.stringify(results), /private-context|host\.example/);
});

test('DOCKER_HOST is used directly when no context is explicitly selected', () => {
  const { run, calls } = fixture();
  const endpoint = 'unix:///run/user/1000/docker.sock';
  const results = inventory({ ...linux, run, environment: { DOCKER_HOST: endpoint } });
  assert.equal(exitCode(results), 0);
  const daemonCalls = calls.filter(([, args]) => args.includes('--host'));
  assert.ok(daemonCalls.length > 0);
  assert.ok(daemonCalls.every(([, args, env]) => args[1] === endpoint && !env.DOCKER_HOST));
  assert.ok(calls.every(([, args]) => !args.includes('context')));
});

test('failed or malformed probes cannot clear reservations or expose their output', () => {
  const { run } = fixture({
    ss: new Error('sensitive socket output'),
    info: 'linux x86_64 active true',
    ps: 'privateid',
    inspect: 'not JSON',
    'service ls': 'otherid',
    'service inspect': new Error('sensitive manager output'),
  });
  const results = inventory({ ...linux, run });
  assert.equal(exitCode(results), 2);
  assert.ok(portKeys(results).every(result => result.status === 'UNKNOWN'));
  assert.doesNotMatch(JSON.stringify(results), /sensitive|privateid|otherid|not JSON/);
});

test('missing required tools and unsupported runtime are flagged without pretending compatibility', () => {
  const { run } = fixture({ curl: new Error('missing'), compose: '1.29.2' });
  const results = inventory({ ...linux, arch: 'arm64', nodeVersion: '22.16.0', run });
  assert.equal(exitCode(results), 1);
  assert.deepEqual(Object.entries(resultsWith(results)).filter(([, status]) => status === 'FAIL').map(([label]) => label), [
    'Linux x86-64 host', 'Node.js 22.17 or newer', 'curl available', 'Docker Compose v2 or newer available',
  ]);
});

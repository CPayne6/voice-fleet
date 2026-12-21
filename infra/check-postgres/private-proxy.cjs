'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const dashboard = 'fleet.private.example.com';
const voice = 'voice.private.example.com';
const unknown = 'other.private.example.com';
const markers = ['fixture-access-assertion', 'fixture-access-cookie', 'fixture-room-token'];

function upstream(label) {
  const received = [];
  function record(request) {
    received.push({ url: request.url, host: request.headers.host,
      upgrade: request.headers.upgrade, connection: request.headers.connection,
      assertion: request.headers['cf-access-jwt-assertion'], cookie: request.headers.cookie });
  }
  const server = http.createServer((request, response) => {
    record(request);
    if (request.url.startsWith('/disconnect')) request.socket.destroy();
    else response.end(label);
  });
  server.on('upgrade', (request, socket) => {
    record(request);
    socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  return { server, received };
}

async function main() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const fixture = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'fleet-proxy-'));
  const control = upstream('control');
  const livekit = upstream('livekit');
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 20000 });
  const image = 'nginx:1.28-alpine';
  let container;
  try {
    await Promise.all([once(control.server, 'listening'), once(livekit.server, 'listening')]);
    const cert = path.join(fixture, 'cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=' + dashboard, '-addext', `subjectAltName=DNS:${dashboard},DNS:${voice},DNS:${unknown}`,
      '-keyout', path.join(fixture, 'key.pem'), '-out', cert], { stdio: 'ignore' });
    const config = fs.readFileSync('docs/examples/nginx-private.conf', 'utf8')
      .replaceAll('192.0.2.10:443', '127.0.0.1:14443')
      .replace('127.0.0.1:3210', '127.0.0.1:' + control.server.address().port)
      .replace('192.0.2.10:7880', '127.0.0.1:' + livekit.server.address().port)
      .replace(/\/etc\/fleet-tls\/(?:dashboard|voice)-chain.pem/g, '/fixture/cert.pem')
      .replace(/\/etc\/fleet-tls\/(?:dashboard|voice)-key.pem/g, '/fixture/key.pem');
    fs.writeFileSync(path.join(fixture, 'nginx.conf'), config);
    const args = ['run', '--rm', '--network', 'host', '-v', fixture + ':/fixture:ro',
      '--entrypoint', 'nginx'];
    docker(...args, image, '-t', '-c', '/fixture/nginx.conf');
    container = docker(...args, '-d', image, '-g', 'daemon off;', '-c', '/fixture/nginx.conf').trim();
    const ca = fs.readFileSync(cert);
    function request(servername, host = servername, url = '/', upgrade = false) {
      return new Promise((resolve, reject) => {
        const headers = { Host: host, 'Cf-Access-Jwt-Assertion': markers[0], Cookie: 'CF_Authorization=' + markers[1] };
        if (upgrade) Object.assign(headers, { Upgrade: 'websocket', Connection: 'Upgrade' });
        const req = https.request({ host: '127.0.0.1', port: 14443, servername, ca, path: url,
          headers, agent: false, signal: AbortSignal.timeout(3000) }, response => {
          let body = '';
          response.setEncoding('utf8').on('data', chunk => { body += chunk; });
          response.on('end', () => resolve({ status: response.statusCode, body }));
          response.on('error', reject);
        });
        req.on('upgrade', (response, socket) => { socket.destroy(); resolve({ status: response.statusCode }); });
        req.on('error', reject);
        req.end();
      });
    }
    for (let attempt = 0; ; attempt++) {
      try {
        assert.deepEqual(await request(dashboard), { status: 200, body: 'control' });
        break;
      } catch (error) {
        if (error.code !== 'ECONNREFUSED' || attempt === 24) throw error;
        await delay(200);
      }
    }
    assert.deepEqual(await request(voice), { status: 200, body: 'livekit' });
    assert.equal((await request(dashboard, voice)).status, 421);
    assert.equal((await request(voice, dashboard)).status, 421);
    assert.equal((await request(dashboard, unknown)).status, 421);
    assert.equal((await request(dashboard, unknown, 'https://' + dashboard + '/')).status, 421);
    await assert.rejects(request(unknown), /unrecognized name/i);
    assert.equal(control.received.length, 1);
    assert.equal(livekit.received.length, 1);
    assert.equal((await request(dashboard, dashboard, '/socket.io/', true)).status, 101);
    assert.equal((await request(voice, voice, '/rtc?access_token=' + markers[2], true)).status, 101);
    assert.equal((await request(voice, voice, '/disconnect?access_token=' + markers[2])).status, 502);
    for (const [received, name] of [[control.received, dashboard], [livekit.received, voice]]) {
      assert.equal(received[1].host, name);
      assert.equal(received[1].upgrade, 'websocket');
      assert.equal(received[1].connection, 'upgrade');
    }
    assert.equal(control.received[1].assertion, markers[0]);
    assert.equal(control.received[1].cookie, 'CF_Authorization=' + markers[1]);
    assert.equal(livekit.received[1].assertion, undefined);
    assert.equal(livekit.received[1].cookie, undefined);
    assert.equal(livekit.received[1].url, '/rtc?access_token=' + markers[2]);
    const log = spawnSync('docker', ['logs', container], { encoding: 'utf8', timeout: 20000 });
    assert.equal(log.status, 0, 'Could not read proxy logs');
    const logs = log.stdout + log.stderr;
    assert.ok(markers.every(marker => !logs.includes(marker)), 'Proxy logged a fixture credential');
    console.log('PASS: NGINX exact TLS routing, WebSocket upgrades and credential-safe logs');
  } finally {
    control.server.close();
    livekit.server.close();
    if (container) docker('stop', container);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

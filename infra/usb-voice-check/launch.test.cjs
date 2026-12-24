'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { options, freePorts, bridgeEnvironment, waitForServiceEnd } = require('./launch.cjs');
const valid = ['--workspace','C:\\workspace','--whisper','C:\\whisper.exe','--model','C:\\model.bin','--linux-node','/opt/node','--python','/opt/python','--models','/opt/models','--handoff','C:\\handoff'];
test('requires exact explicit local paths', () => {
  assert.equal(options(valid).python, '/opt/python');
  assert.throws(() => options(valid.slice(0,-2)));
  assert.throws(() => options([...valid.slice(0,-2),'--handoff','relative']));
  assert.throws(() => options([...valid.slice(0,6),'--linux-node','relative',...valid.slice(8)]));
});
test('occupied loopback port fails closed and is not disturbed', async t => {
  const server = net.createServer(); await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  await assert.rejects(freePorts([port]));
  assert.equal(server.listening, true);
});

test('bridge uses fixed limits and excludes inherited provider secrets', () => {
  const env = bridgeEnvironment({ PATH: 'fixture', FLEET_USB_TEST_PORT: '1234', FLEET_USB_MAX_TURNS: '9', CF_ACCESS_AUD: 'private', PGPASSWORD: 'private' }, 'test-secret', '/node');
  assert.equal(env.FLEET_USB_TEST_PORT, '3219'); assert.equal(env.FLEET_USB_MAX_TURNS, '3');
  assert.equal(env.CF_ACCESS_AUD, undefined); assert.equal(env.PGPASSWORD, undefined);
});

test('early service exit clears the lifetime timer and removes listeners', async () => {
  const { EventEmitter } = require('node:events');
  const service = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  const waiting = waitForServiceEnd([service], 900000);
  service.emit('exit');
  assert.equal(await waiting, service);
  assert.equal(service.listenerCount('exit'), 0);
});

test('wrapper refuses an existing handoff without changing it', { skip: process.platform !== 'win32' }, t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-handoff-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, 'marker'); fs.writeFileSync(marker, 'preserve');
  const result = spawnSync('pwsh', ['-NoProfile', '-File', path.join(__dirname, 'launch.ps1'), '-Workspace', 'C:\\fixture', '-Whisper', 'C:\\fixture', '-Model', 'C:\\fixture', '-LinuxNode', '/node', '-Python', '/python', '-Models', '/models', '-Handoff', dir], { encoding: 'utf8', timeout: 10000 });
  assert.notEqual(result.status, 0); assert.equal(fs.readFileSync(marker, 'utf8'), 'preserve');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checklist, localProbe } = require('./operator-ready.cjs');
const host = { platform: 'linux', arch: 'x64', nodeVersion: '22.17.0' };
const self = { FLEET_IMAGE: 'ghcr.io/owner/fleet', POSTGRES_PASSWORD: 'privatefixture', CF_ACCESS_TEAM: 'team', CF_ACCESS_AUD: 'aud', CF_ACCESS_OWNER: 'owner@invalid.test', FLEET_LAN_IP: 'fixture', LIVEKIT_API_KEY: 'key', LIVEKIT_API_SECRET: 'secret', WHISPER_MODEL_DIR: '/models', LIVEKIT_URL: 'wss://voice.invalid.test' };
const hosted = { PGHOST: 'db', PGDATABASE: 'fleet', PGUSER: 'user', PGPASSWORD: 'privatefixture', CF_ACCESS_TEAM: 'team', CF_ACCESS_AUD: 'aud', FLEET_HOSTED_OWNER_ORIGIN: 'https://owner.invalid.test', FLEET_HOSTED_DEVICE_ORIGIN: 'https://device.invalid.test', LIVEKIT_API_KEY: 'key', LIVEKIT_API_SECRET: 'secret', LIVEKIT_URL: 'wss://voice.invalid.test', LIVEKIT_INTERNAL_URL: 'ws://127.0.0.1:7880', FLEET_LOCAL_STT: '1' };
test('self-host reports prerequisites and manual checks without values', () => {
  const rows = checklist('self-host', self, host);
  assert.ok(!rows.some(r => r.status === 'FAIL'));
  assert.ok(rows.some(r => r.status === 'MANUAL' && r.label.includes('Android')));
  assert.ok(!JSON.stringify(rows).includes('privatefixture'));
  assert.ok(checklist('self-host', { ...self, LIVEKIT_URL: 'http://bad' }, host).some(r => r.status === 'FAIL'));
  assert.ok(checklist('self-host', self, { ...host, privateFile: false }).some(r => r.status === 'FAIL'));
  assert.ok(checklist('self-host', { ...self, FLEET_IMAGE: '' }, host).some(r => r.status === 'FAIL'));
  assert.ok(checklist('self-host', { ...self, LIVEKIT_URL: 'wss://127.0.0.1' }, host).some(r => r.status === 'FAIL'));
});
test('hosted validates distinct origins and local speech opt-in', () => {
  assert.ok(!checklist('hosted', hosted, host).some(r => r.status === 'FAIL'));
  assert.ok(checklist('hosted', { ...hosted, FLEET_HOSTED_DEVICE_ORIGIN: hosted.FLEET_HOSTED_OWNER_ORIGIN }, host).some(r => r.status === 'FAIL'));
  assert.ok(checklist('hosted', { ...hosted, FLEET_LOCAL_STT: '0' }, host).some(r => r.status === 'FAIL'));
  assert.ok(checklist('hosted', { ...hosted, FLEET_HOSTED_DEVICE_ORIGIN: 'https://OWNER.invalid.test/' }, host).some(r => r.status === 'FAIL'));
  assert.ok(checklist('hosted', { ...hosted, FLEET_HOSTED_OWNER_ORIGIN: 'https://localhost' }, host).some(r => r.status === 'FAIL'));
  assert.ok(checklist('hosted', { ...hosted, LIVEKIT_INTERNAL_URL: 'http://invalid' }, host).some(r => r.status === 'FAIL'));
  assert.ok(checklist('hosted', { ...hosted, LIVEKIT_API_KEY: '' }, host).some(r => r.status === 'FAIL'));
});
test('hosted preflight catches invalid startup settings without echoing installer secrets',()=>{
  const pinned={...hosted,FLEET_CONNECT_ARCHIVE_URL:hosted.FLEET_HOSTED_DEVICE_ORIGIN+'/fleet.tgz',FLEET_CONNECT_ARCHIVE_SHA256:'1'.repeat(64)};
  assert.ok(!checklist('hosted',pinned,host).some(row=>row.status==='FAIL'));
  for(const patch of [
    {CF_ACCESS_TEAM:'team.cloudflareaccess.com'},{FLEET_HOSTED_DEVICE_ORIGIN:'https://device.invalid.test/'},
    {FLEET_HOSTED_DEVICE_PORT:'03210'},{FLEET_HOSTED_OWNER_PORT:'65536'},{FLEET_HOSTED_DEVICE_PORT:'0'},
    {FLEET_CONNECT_ARCHIVE_URL:hosted.FLEET_HOSTED_OWNER_ORIGIN+'/fleet.tgz'},
    {FLEET_CONNECT_ARCHIVE_URL:pinned.FLEET_CONNECT_ARCHIVE_URL+'?secret=privatefixture'},
    {FLEET_CONNECT_ARCHIVE_SHA256:''},{FLEET_CONNECT_ARCHIVE_SUPPORTS_EDITS:'true'},
  ]){
    const rows=checklist('hosted',{...pinned,...patch},host);
    assert.ok(rows.some(row=>row.status==='FAIL'));
    assert.doesNotMatch(JSON.stringify(rows),/privatefixture/);
  }
});
test('loopback probes are explicit and report bounded labels', async () => {
  assert.equal((await localProbe('hosted', hosted, { hostedCheck: async () => {} })).status, 'PASS');
  assert.equal((await localProbe('hosted', hosted, { hostedCheck: async () => { throw Error('privatefixture'); } })).status, 'UNKNOWN');
  assert.equal((await localProbe('self-host', self, { selfCheck: async () => [{ label: 'Control HTTP health with PostgreSQL', ok: false }] })).status, 'FAIL');
});
test('default CLI requires no network and never prints configuration values', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-operator-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings');
  fs.writeFileSync(file, Object.entries(self).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
  const result = spawnSync(process.execPath, [path.join(__dirname, 'operator-ready.cjs'), '--self-host', '--config', file], { encoding: 'utf8' });
  assert.ok([1, 2].includes(result.status));
  assert.match(result.stdout, /UNKNOWN: Local health not checked/);
  assert.doesNotMatch(result.stdout + result.stderr, /privatefixture|owner@invalid|voice\.invalid/);
});

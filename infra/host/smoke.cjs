#!/usr/bin/env node
'use strict';
const { spawn, spawnSync } = require('node:child_process');
const { access, readFile } = require('node:fs/promises');
const { constants } = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const root = process.cwd();
const runner = path.join(root, 'runner');
const main = path.join(runner, 'dist', 'main.js');
const publicDir = path.join(runner, 'public');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function ensurePortFree() {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', error => reject(new Error(`Port 127.0.0.1:3210 is unavailable: ${error.message}`)));
    server.listen(3210, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}
function request(method, url) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: 3210, path: url, method, timeout: 2000,
      headers: method === 'POST' ? { 'content-type': 'application/json' } : {} }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.end(method === 'POST' ? '{}' : undefined);
  });
}
async function mainCheck() {
  if (process.platform !== 'linux') throw new Error('This smoke check requires Linux');
  await access(main, constants.R_OK);
  for (const entry of ['index.html','login.html']) {
    const html = await readFile(path.join(publicDir, entry), 'utf8');
    const assetMatches = [...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g)];
    if (!assetMatches.length) throw new Error(entry+' has no bundled assets');
    for (const match of assetMatches) {
      const relative = match[1].slice(1);
      if (relative.split('/').some(part => part === '..' || part === '.')) throw new Error('Invalid UI asset path');
      await access(path.join(publicDir, relative), constants.R_OK);
    }
  }
  // Load the hosted entry point from the extracted production dependency tree. Do not open a database connection.
  const hosted = require(path.join(runner,'dist','hosted-main.js'));
  const settings = hosted.hostedConfig({PGHOST:'127.0.0.1',CF_ACCESS_TEAM:'smoke-test',CF_ACCESS_AUD:'smoke-audience',
    FLEET_HOSTED_OWNER_ORIGIN:'https://owner.invalid',FLEET_HOSTED_DEVICE_ORIGIN:'https://device.invalid'});
  if (typeof hosted.startHosted!=='function' || settings.ownerPort===settings.devicePort) throw new Error('Invalid hosted service');
  const probe = `const {createRequire}=require('node:module'); const {pathToFileURL}=require('node:url'); (async()=>{const r=createRequire(process.argv[1]); const v=createRequire(r.resolve('@fleet/voice')); const sdk=await import(pathToFileURL(v.resolve('@livekit/rtc-node')).href); if(typeof sdk.Room!=='function'||typeof sdk.dispose!=='function')throw Error('RTC exports missing'); await sdk.dispose();})().catch(e=>{console.error(e);process.exitCode=1});`;
  const result = spawnSync(process.execPath, ['-e', probe, main], { cwd: runner, encoding: 'utf8', timeout: 30000 });
  if (result.error || result.status !== 0) throw new Error(`LiveKit RTC probe failed: ${result.error?.message || result.stderr}`);
  await ensurePortFree();
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', FLEET_BIND: '127.0.0.1', FLEET_UI: '../public', FLEET_WORKER_MODE: 'disabled', CF_ACCESS_TEAM: 'smoke-test', CF_ACCESS_AUD: 'smoke-audience', CF_ACCESS_OWNER: 'smoke@example.invalid' };
  const child = spawn(process.execPath, [main], { cwd: runner, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', chunk => { output = (output + chunk).slice(-8192); }); child.stderr.on('data', chunk => { output = (output + chunk).slice(-8192); });
  let exited = false; let exitCode; let exitSignal;
  const done = new Promise(resolve => child.once('exit', (code, signal) => { exited = true; exitCode = code; exitSignal = signal; resolve(); }));
  try {
    const deadline = Date.now() + 15000;
    let healthy = false;
    while (Date.now() < deadline && !exited) {
      try { if (await request('GET', '/health') === 200) { healthy = true; break; } } catch {}
      await delay(150);
    }
    if (!healthy) throw new Error(`Control failed to become healthy: ${output}`);
    for (const [method, url] of [['GET', '/'], ['GET', '/api/jobs'], ['POST', '/api/voice/token']]) {
      const status = await request(method, url);
      if (status !== 401) throw new Error(`${method} ${url}: expected 401, got ${status}`);
    }
  } finally {
    if (!exited) child.kill('SIGTERM');
    await Promise.race([done, new Promise(resolve => setTimeout(resolve, 10000).unref())]);
    if (!exited) { child.kill('SIGKILL'); await done; throw new Error('Control did not shut down cleanly'); }
  }
  if (exitCode !== 0 && exitSignal !== 'SIGTERM') throw new Error(`Control exited unexpectedly: ${exitCode ?? exitSignal}; ${output}`);
  await ensurePortFree();
  console.log('Package smoke check passed');
}
mainCheck().catch(error => { console.error(error.message); process.exitCode = 1; });

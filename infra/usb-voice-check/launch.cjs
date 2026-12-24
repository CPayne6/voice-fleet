// Local-only orchestrator. All service output is discarded, including transcripts.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const EXPECTED_BINARY = '214418f6705775f8a10fa21f9e4c76f1cd64b3446253cb4d6d9ce0d7c54e9292';
const EXPECTED_MODEL = 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002';
function options(args) {
  const names = ['workspace', 'whisper', 'model', 'linux-node', 'python', 'models', 'handoff'];
  if (args.length !== names.length * 2) throw Error('Invalid options');
  const out = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || !names.includes(key) || out[key] || !args[i + 1]) throw Error('Invalid options');
    out[key] = args[i + 1];
  }
  if (names.some(name => !out[name])) throw Error('Missing option');
  for (const key of ['workspace', 'whisper', 'model', 'handoff']) if (!path.win32.isAbsolute(out[key]) || !/^[A-Za-z]:[\\/]/.test(out[key])) throw Error('Local Windows path required');
  for (const key of ['linux-node', 'python', 'models']) if (!out[key].startsWith('/') || /[\r\n\0]/.test(out[key])) throw Error('Absolute Linux path required');
  return out;
}
async function sha256(file) {
  const digest = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}
function freePorts(ports) {
  const held = [];
  return (async () => {
    try {
      for (const port of ports) {
        const server = net.createServer(); held.push(server);
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve); });
      }
    } finally { await Promise.all(held.map(server => new Promise(resolve => server.close(() => resolve())))); }
  })();
}
async function waitReady(url, child, ms, headers = {}) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (child.exitCode !== null || child.signalCode !== null) throw Error('Service stopped');
    try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(1000), redirect: 'error' }); await r.body?.cancel(); if (r.ok) { await delay(250); if (child.exitCode === null && child.signalCode === null) return; } } catch {}
    await delay(250);
  }
  throw Error('Service unavailable');
}
function localEnvironment(source) {
  const inherited = ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'COMSPEC'];
  return Object.fromEntries(inherited.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
}
function bridgeEnvironment(source, secret, linuxNode) {
  return Object.assign(localEnvironment(source), { FLEET_USB_TEST_SECRET: secret, FLEET_USB_LINUX_NODE: linuxNode, FLEET_LOCAL_SPEECH: '1', FLEET_USB_TEST_PORT: '3219', FLEET_USB_MAX_TURNS: '3' });
}
function waitForServiceEnd(children, ms) {
  return new Promise(resolve => {
    let timer;
    const listeners = children.map(child => {
      const fn = () => finish(child);
      child.once('exit', fn);
      return [child, fn];
    });
    function finish(child) {
      clearTimeout(timer);
      for (const [target, fn] of listeners) target.removeListener('exit', fn);
      resolve(child);
    }
    timer = setTimeout(() => finish(null), ms);
    const exited = children.find(child => child.exitCode !== null || child.signalCode !== null);
    if (exited) finish(exited);
  });
}
async function main(args) {
  if (process.platform !== 'win32') throw Error('Windows required');
  const o = options(args);
  console.log('Checking local prerequisites.');
  if (!fs.statSync(o.whisper).isFile() || !fs.statSync(o.model).isFile()) throw Error('Regular files required');
  if (await sha256(o.whisper) !== EXPECTED_BINARY || await sha256(o.model) !== EXPECTED_MODEL) throw Error('Unverified local Whisper binary or model');
  console.log('Local model files verified.');
  for (const file of ['infra/usb-voice-check/bridge.cjs', 'infra/kokoro/server.py', 'apps/control/dist/voice-room.js', 'apps/voice/dist/commands.js', 'packages/fleet/dist/commands.js']) if (!fs.statSync(path.join(o.workspace, file)).isFile()) throw Error('Workspace build missing');
  console.log('Local workspace checked.');
  const handoff = path.join(o.handoff, 'secret.txt');
  if (!fs.statSync(o.handoff).isDirectory() || !fs.statSync(handoff).isFile()) throw Error('Handoff directory invalid');
  console.log('Protected handoff checked.');
  await freePorts([8080, 8880, 3219]);
  console.log('Windows loopback ports checked.');
  const check = spawn('wsl.exe', ['--exec', o.python, '-I', '-c', "import socket; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind(('127.0.0.1',8880)); s.close()"], { stdio: 'ignore', windowsHide: true, env: localEnvironment(process.env) });
  const checked = await new Promise(resolve => {
    const timer = setTimeout(() => { check.kill(); resolve(false); }, 10000);
    check.once('error', () => { clearTimeout(timer); resolve(false); });
    check.once('exit', code => { clearTimeout(timer); resolve(code === 0); });
  });
  if (!checked) throw Error('Linux loopback port unavailable');
  const children = [];
  let done = false;
  const stop = () => { if (done) return; done = true; for (const child of children.reverse()) { if (child.stdin && !child.stdin.destroyed) child.stdin.end(); if (child.exitCode === null) child.kill(); }  };
  process.once('SIGINT', stop); process.once('SIGTERM', stop); process.once('exit', stop);
  const child = (file, argv, opts = {}) => { const p = spawn(file, argv, { windowsHide: true, stdio: 'ignore', env: localEnvironment(process.env), ...opts }); p.on('error', stop); children.push(p); return p; };
  try {
    const secret = fs.readFileSync(handoff, 'utf8');
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw Error('Invalid handoff');
    console.log('Starting local transcription.');
    const whisper = child(o.whisper, ['--host', '127.0.0.1', '--port', '8080', '--model', o.model, '--threads', '4']);
    await waitReady('http://127.0.0.1:8080/', whisper, 45000);
    const script = path.join(o.workspace, 'infra/kokoro/server.py');
    const m = /^([A-Za-z]):[\\/](.*)$/.exec(script); if (!m) throw Error('WSL workspace path required');
    const linuxScript = '/mnt/' + m[1].toLowerCase() + '/' + m[2].replaceAll('\\', '/');
    const supervisor = [
      'import os,sys,subprocess,time,select,signal',
      'signal.signal(signal.SIGTERM,lambda *_:sys.exit(1))',
      'p=subprocess.Popen(sys.argv[1:],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)',
      'deadline=time.monotonic()+900',
      'try:',
      ' while p.poll() is None and time.monotonic()<deadline:',
      '  ready,_,_=select.select([sys.stdin],[],[],0.5)',
      '  if ready and not sys.stdin.buffer.read1(1): break',
      'finally:',
      ' if p.poll() is None:',
      '  p.terminate()',
      '  try: p.wait(timeout=3)',
      '  except subprocess.TimeoutExpired: p.kill(); p.wait()',
    ].join('\n');
    console.log('Starting local speech.');
    const engine = child('wsl.exe', ['--exec', o.python, '-I', '-c', supervisor, 'env', 'FLEET_KOKORO_MODEL_DIR=' + o.models, 'FLEET_KOKORO_THREADS=4', o.python, '-I', linuxScript], { stdio: ['pipe', 'ignore', 'ignore'] });
    await waitReady('http://127.0.0.1:8880/health', engine, 120000);
    const env = bridgeEnvironment(process.env, secret, o['linux-node']);
    const bridge = child(process.execPath, [path.join(o.workspace, 'infra/usb-voice-check/bridge.cjs')], { cwd: o.workspace, env });
    await waitReady('http://127.0.0.1:3219/ready', bridge, 15000, { authorization: 'Bearer ' + secret });
    console.log('Ready. The protected handoff contains the one-run credential. Stop with Ctrl+C.');
    const ended = await waitForServiceEnd([whisper, engine, bridge], 900000);
    if (ended && ended !== bridge) throw Error('Local service stopped');
  } finally { stop(); }
}
module.exports = { options, freePorts, sha256, bridgeEnvironment, waitForServiceEnd, EXPECTED_BINARY, EXPECTED_MODEL };
if (require.main === module) {
  // The wrapper assigns this process to its kill-on-close job before permitting startup.
  process.stdin.setEncoding('utf8');
  process.stdin.once('data', data => {
    if (data !== 'go\n' && data !== 'go\r\n') { console.error('Local USB voice fixture unavailable.'); process.exitCode = 1; return; }
    main(process.argv.slice(2)).catch(() => { console.error('Local USB voice fixture unavailable.'); process.exitCode = 1; });
  });
}

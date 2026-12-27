'use strict';
// Read-only checklist. The default performs no network calls or service discovery.
const fs = require('node:fs');
const { parseEnv } = require('node:util');
const { hostChecks } = require('./preflight.cjs');
const { readiness } = require('./readiness.cjs');
const hostedReady = require('./hosted-ready.cjs');

function secureOrigin(value, scheme) {
  try { const u = new URL(value); return u.protocol === scheme && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash && !!u.hostname; } catch { return false; }
}
function reachableOrigin(value, scheme) {
  if (!secureOrigin(value, scheme)) return false;
  const hostname = new URL(value).hostname.toLowerCase();
  return hostname !== 'localhost' && !hostname.endsWith('.localhost') && !/^127\./.test(hostname) && hostname !== '0.0.0.0' && hostname !== '[::1]' && hostname !== '[::]';
}
function checklist(mode, env, { platform, arch, nodeVersion, privateFile = true } = {}) {
  const out = [];
  const add = (status, label) => out.push({ status, label });
  for (const { ok, label } of hostChecks({ platform, arch, nodeVersion })) add(ok ? 'PASS' : 'FAIL', label);
  add(privateFile ? 'PASS' : 'FAIL', 'Configuration is a private regular file (owner-only permissions)');
  const group = (label, keys) => add(keys.every(key => typeof env[key] === 'string' && env[key].trim() && !/[<>]|\$\{|^(?:replace|change|example|dummy|your[-_]|placeholder)/i.test(env[key].trim())) ? 'PASS' : 'FAIL', label);
  if (mode === 'self-host') {
    group('Self-host image, database and Access settings present; complete the private .env', ['FLEET_IMAGE', 'POSTGRES_PASSWORD', 'CF_ACCESS_TEAM', 'CF_ACCESS_AUD', 'CF_ACCESS_OWNER']);
    group('Self-host voice settings present; configure LiveKit and local Whisper', ['FLEET_LAN_IP', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'WHISPER_MODEL_DIR']);
    add(reachableOrigin(env.LIVEKIT_URL, 'wss:') ? 'PASS' : 'FAIL', 'LiveKit signaling uses a WSS origin');
    add('MANUAL', 'Run node infra/host/preflight.cjs for model hashes and Compose configuration');
    add('MANUAL', 'Check the dedicated Linux runner and provider gateway before coding jobs (see docs/RUNNER.md)');
  } else if (mode === 'hosted') {
    group('Hosted database and Access settings present; complete hosted.env', ['PGHOST', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'CF_ACCESS_TEAM', 'CF_ACCESS_AUD']);
    const origins=[env.FLEET_HOSTED_OWNER_ORIGIN,env.FLEET_HOSTED_DEVICE_ORIGIN];
    add(origins.every(o=>reachableOrigin(o,'https:') && new URL(o).origin===o) && origins[0]!==origins[1] ? 'PASS':'FAIL',
      'Hosted owner and device origins are distinct canonical HTTPS origins without trailing slashes');
    const ports=[env.FLEET_HOSTED_OWNER_PORT??'3210',env.FLEET_HOSTED_DEVICE_PORT??'3212'];
    add(ports.every(p=>/^\d{1,5}$/.test(p)&&Number(p)>0&&Number(p)<=65535) && Number(ports[0])!==Number(ports[1]) ? 'PASS':'FAIL',
      'Hosted owner and device ports are valid and distinct');
    add(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(env.CF_ACCESS_TEAM??'') ? 'PASS':'FAIL',
      'Hosted Access team uses a team slug');
    if(env.FLEET_CONNECT_ARCHIVE_URL || env.FLEET_CONNECT_ARCHIVE_SHA256 || env.FLEET_CONNECT_ARCHIVE_SUPPORTS_EDITS) {
      let valid=false;
      try {
        const archive=new URL(env.FLEET_CONNECT_ARCHIVE_URL);
        valid=archive.origin===origins[1] && !archive.username && !archive.password && !archive.search && !archive.hash &&
          /^[a-f0-9]{64}$/.test(env.FLEET_CONNECT_ARCHIVE_SHA256??'') &&
          ['', '1'].includes(env.FLEET_CONNECT_ARCHIVE_SUPPORTS_EDITS??'');
      }catch{}
      add(valid?'PASS':'FAIL','Connector archive uses a pinned SHA-256 and the device origin');
    }
    group('Hosted voice credentials and internal signaling present; configure LiveKit and local Whisper', ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_INTERNAL_URL']);
    add(reachableOrigin(env.LIVEKIT_URL, 'wss:') && (secureOrigin(env.LIVEKIT_INTERNAL_URL, 'ws:') || secureOrigin(env.LIVEKIT_INTERNAL_URL, 'wss:')) && env.FLEET_LOCAL_STT === '1' ? 'PASS' : 'FAIL', 'Hosted WSS signaling and local transcription enabled');
    add('MANUAL', 'Verify the local Whisper model and hosted voice-agent health using docs/HOSTED.md');
    add('MANUAL', 'Check each paired provider login, explicit grant and local workspace on its agent computer');
  } else throw Error('Invalid mode');
  add('MANUAL', 'Verify Cloudflare Access, TLS trust, private routes and device policy with the operator');
  add('MANUAL', 'Verify Android app origin, certificate trust, sign-in, microphone and headset permissions on the phone');
  add('MANUAL', 'Run the documented physical phone signaling, media and speech test');
  return out;
}
async function localProbe(mode, env, dependencies = {}) {
  try {
    if (mode === 'hosted') {
      await (dependencies.hostedCheck || hostedReady.check)(env);
      return { status: 'PASS', label: 'Loopback hosted ingress health and isolation' };
    }
    const rows = await (dependencies.selfCheck || readiness)({}, { run: () => { throw Error('Docker checks disabled'); } });
    const row = rows.find(item => item.label === 'Control HTTP health with PostgreSQL');
    return { status: row?.ok ? 'PASS' : 'FAIL', label: 'Loopback Control health with PostgreSQL' };
  } catch { return { status: 'UNKNOWN', label: 'Loopback health probe could not complete' }; }
}
async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node infra/host/operator-ready.cjs --self-host|--hosted --config PRIVATE_ENV_FILE [--local]\nDefault: configuration only, no network. --local adds fixed loopback health probes; no service is started.');
    return 0;
  }
  const mode = args.includes('--self-host') ? 'self-host' : args.includes('--hosted') ? 'hosted' : null;
  const index = args.indexOf('--config');
  if (!mode || args.filter(x => x === '--self-host' || x === '--hosted').length !== 1 || index < 0 || !args[index + 1] || args.filter(x => x === '--config').length !== 1 || args.some((x, i) => i !== index + 1 && !['--self-host', '--hosted', '--config', '--local'].includes(x))) {
    console.error('Invalid arguments. Use --help.'); return 2;
  }
  let env, privateFile;
  try {
    const stat = fs.lstatSync(args[index + 1]);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error();
    privateFile = (stat.mode & 0o077) === 0;
    env = parseEnv(fs.readFileSync(args[index + 1], 'utf8'));
  } catch { console.error('FAIL: Cannot read a regular configuration file'); return 1; }
  const results = checklist(mode, env, { privateFile });
  if (args.includes('--local')) results.push(await localProbe(mode, env));
  else results.push({ status: 'UNKNOWN', label: 'Local health not checked; add --local when services are running' });
  for (const result of results) console.log(`${result.status}: ${result.label}`);
  return results.some(x => x.status === 'FAIL') ? 1 : 2; // Manual checks are always required.
}
module.exports = { checklist, localProbe, main };
if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(() => { console.error('UNKNOWN: Readiness check could not complete'); process.exitCode = 2; });

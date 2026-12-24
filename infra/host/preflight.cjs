'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseEnv } = require('node:util');
const { spawnSync } = require('node:child_process');
const { composeFiles, composeInvocation } = require('./compose.cjs');
const EXPECTED_MODEL = 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002';
const REQUIRED = ['FLEET_IMAGE', 'POSTGRES_PASSWORD', 'CF_ACCESS_TEAM', 'CF_ACCESS_AUD', 'CF_ACCESS_OWNER', 'FLEET_LAN_IP', 'LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'WHISPER_MODEL_DIR'];
function validate(env, addresses) {
  const errors = [];
  for (const key of REQUIRED) {
    const value = env[key];
    if (!value || /[<>]|\$\{|^(?:replace|change|example|dummy|your[-_]|placeholder)/i.test(value.trim())) errors.push(`${key} is missing or a placeholder`);
  }
  if (env.POSTGRES_PASSWORD && env.POSTGRES_PASSWORD.length < 16) errors.push('POSTGRES_PASSWORD must be at least 16 characters');
  if (env.LIVEKIT_API_SECRET && env.LIVEKIT_API_SECRET.length < 32) errors.push('LIVEKIT_API_SECRET must be at least 32 characters');
  if (env.LIVEKIT_API_KEY && !/^[A-Za-z0-9_-]+$/.test(env.LIVEKIT_API_KEY)) errors.push('LIVEKIT_API_KEY must use letters, digits, underscores or hyphens');
  if (env.LIVEKIT_API_SECRET && !/^[A-Za-z0-9_-]+$/.test(env.LIVEKIT_API_SECRET)) errors.push('LIVEKIT_API_SECRET must use letters, digits, underscores or hyphens');
  if (env.CF_ACCESS_TEAM && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(env.CF_ACCESS_TEAM)) errors.push('CF_ACCESS_TEAM must be a team slug');
  if (env.CF_ACCESS_OWNER && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.CF_ACCESS_OWNER)) errors.push('CF_ACCESS_OWNER must be an email address');
  if (env.FLEET_IMAGE && !/^[a-z0-9][a-z0-9._/-]*(?::[0-9]+)?(?:\/[a-z0-9._-]+)*$/.test(env.FLEET_IMAGE)) errors.push('FLEET_IMAGE must be a lowercase image name without tag');
  if (env.LIVEKIT_URL) {
    try { const url = new URL(env.LIVEKIT_URL); if (url.protocol !== 'wss:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || /^(localhost|127\.|\[)/i.test(url.hostname) || !url.hostname.includes('.')) throw Error(); } catch { errors.push('LIVEKIT_URL must be a reachable wss origin, for example wss://voice.your-domain'); }
  }
  const tunnelEnabled = env.COMPOSE_PROFILES?.split(',').some(profile => ['tunnel', '*'].includes(profile.trim()));
  if (tunnelEnabled && (!env.TUNNEL_TOKEN?.trim() || /[<>]|\$\{|^(?:replace|change|example|dummy|your[-_]|placeholder)/i.test(env.TUNNEL_TOKEN.trim()))) errors.push('TUNNEL_TOKEN is required when the tunnel profile is enabled');
  if (env.FLEET_LAN_IP && !addresses.includes(env.FLEET_LAN_IP)) errors.push('FLEET_LAN_IP must match a non-loopback local IPv4 address');
  if (env.WHISPER_MODEL_DIR && (!path.isAbsolute(env.WHISPER_MODEL_DIR) || env.WHISPER_MODEL_DIR.includes(':'))) errors.push('WHISPER_MODEL_DIR must be an absolute path without a colon');
  if (env.FLEET_WAKE_PHRASE && (!env.FLEET_WAKE_PHRASE.trim() || /[\r\n]/.test(env.FLEET_WAKE_PHRASE))) errors.push('FLEET_WAKE_PHRASE must be a nonblank single line');
  if (env.FLEET_WHISPER_THREADS && (!/^\d+$/.test(env.FLEET_WHISPER_THREADS) || +env.FLEET_WHISPER_THREADS < 1 || +env.FLEET_WHISPER_THREADS > 128)) errors.push('FLEET_WHISPER_THREADS must be between 1 and 128');
  if (env.FLEET_EARLY_STT && !['0', '1'].includes(env.FLEET_EARLY_STT)) errors.push('FLEET_EARLY_STT must be 0 or 1');
  if (!['', '0', '1'].includes(env.FLEET_KOKORO_ENABLED ?? '')) errors.push('FLEET_KOKORO_ENABLED must be 0 or 1');
  if (env.FLEET_KOKORO_ENABLED === '1' && (!env.FLEET_KOKORO_MODEL_DIR || !path.isAbsolute(env.FLEET_KOKORO_MODEL_DIR) || env.FLEET_KOKORO_MODEL_DIR.includes(':'))) errors.push('FLEET_KOKORO_MODEL_DIR must be an absolute path without a colon');
  if (env.FLEET_KOKORO_THREADS && !/^[1-8]$/.test(env.FLEET_KOKORO_THREADS)) errors.push('FLEET_KOKORO_THREADS must be between 1 and 8');
  return errors;
}
const KOKORO_MODELS = {
  'config.json': '5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f',
  'kokoro-v1_0.pth': '496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4',
  'af_heart.pt': '0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff',
};
async function verifyKokoroModels(dir, expected = KOKORO_MODELS) {
  for (const [name, digest] of Object.entries(expected)) {
    try {
      const file = path.join(dir, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) return false;
      const hash = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
      if (hash.digest('hex') !== digest) return false;
    } catch { return false; }
  }
  return true;
}
function hostChecks({ platform = process.platform, arch = process.arch, nodeVersion = process.versions.node } = {}) {
  const [major, minor] = nodeVersion.split('.').map(Number);
  return [
    { label: 'Linux x86-64 host', ok: platform === 'linux' && arch === 'x64' },
    { label: 'Node.js 22.17 or newer', ok: typeof parseEnv === 'function' && (major > 22 || major === 22 && minor >= 17) },
  ];
}
async function preflight(dir = process.cwd()) {
  const checks = hostChecks();
  const errors = checks.filter(check => !check.ok).map(check => 'Required: ' + check.label);
  if (!checks[1].ok) return errors;
  for (const file of composeFiles) {
    try { if (!fs.statSync(path.join(dir, file)).isFile()) throw Error(); } catch { errors.push(`Missing ${file}`); }
  }
  let env;
  try {
    const file = path.join(dir, '.env');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error();
    if ((stat.mode & 0o077) !== 0) errors.push('.env must not be accessible to group or others (chmod 600)');
    env = parseEnv(fs.readFileSync(file, 'utf8'));
  } catch { return [...errors, 'Cannot read a regular .env file']; }
  const addresses = Object.values(os.networkInterfaces()).flat().filter(x => x && x.family === 'IPv4' && !x.internal).map(x => x.address);
  errors.push(...validate(env, addresses));
  if (env.WHISPER_MODEL_DIR && path.isAbsolute(env.WHISPER_MODEL_DIR)) {
    try {
      const hash = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(path.join(env.WHISPER_MODEL_DIR, 'ggml-base.en.bin'))) hash.update(chunk);
      if (hash.digest('hex') !== EXPECTED_MODEL) errors.push('Whisper model SHA-256 does not match the expected base.en model');
    } catch { errors.push('Cannot read ggml-base.en.bin in WHISPER_MODEL_DIR'); }
  }
  if (env.FLEET_KOKORO_ENABLED === '1') {
    try { if (!fs.statSync(path.join(dir, 'compose.kokoro.yaml')).isFile()) throw Error(); } catch { errors.push('Missing compose.kokoro.yaml'); }
    if (env.FLEET_KOKORO_MODEL_DIR && path.isAbsolute(env.FLEET_KOKORO_MODEL_DIR) && !await verifyKokoroModels(env.FLEET_KOKORO_MODEL_DIR)) errors.push('Kokoro model files are missing or do not match the expected SHA-256 hashes');
    if (!errors.length) {
      const image = spawnSync('docker', ['image', 'inspect', 'voice-fleet-kokoro:local'], { stdio: 'ignore', timeout: 30000 });
      if (image.error || image.status !== 0) errors.push('Build the local Kokoro image before installation or update');
    }
  }
  if (!errors.length) {
    const { args, options } = composeInvocation(dir, ['config', '--quiet']);
    const result = spawnSync('docker', args, { ...options, stdio: 'ignore', timeout: 30000 });
    if (result.error || result.status !== 0) errors.push('Docker Compose configuration check failed or Docker Compose is unavailable');
  }
  return errors;
}
module.exports = { hostChecks, preflight, validate, EXPECTED_MODEL, KOKORO_MODELS, verifyKokoroModels };
if (require.main === module) {
  if (process.argv.slice(2).includes('--help')) { console.log('Usage: node preflight.cjs\nRun from the extracted Linux bundle directory. Read-only; does not start services.'); }
  else if (process.argv.length !== 2) { console.error('Unknown arguments; use --help'); process.exitCode = 2; }
  else preflight().then(errors => { if (errors.length) { for (const error of errors) console.error(`FAIL: ${error}`); process.exitCode = 1; } else console.log('PASS: host, configuration, model and Compose checks'); }).catch(() => { console.error('FAIL: preflight could not complete'); process.exitCode = 1; });
}

'use strict';
const fs = require('node:fs');
const { parseEnv } = require('node:util');
const { execFileSync } = require('node:child_process');

function validateRepo(repo) {
  if (typeof repo !== 'string' || !/^(?:\/[a-zA-Z0-9_.\/-]+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+)$/.test(repo) || repo.includes('..')) throw Error('Invalid repository');
}
function validateBranch(branch) {
  if (typeof branch !== 'string' || !/^[a-zA-Z0-9_][\w.\/-]*$/.test(branch) || branch.includes('..') || /\/\.|\/\/|[\/.]$|\.lock(\/|$)/.test(branch)) throw Error('Invalid branch');
}
function validateCheck(check) {
  if (!Array.isArray(check) || !check.length || !check.every(value => typeof value === 'string' && value.trim() && !/[\x00\r\n]/.test(value))) throw Error('Invalid project check');
}
function settings(password, args, inspect, config = {}) {
  if (!/^[a-zA-Z0-9_-]{16,}$/.test(password || '')) throw Error('Use the generated database password');
  const [mode, repo, branch, image, network, socket] = args;
  const lines = ['PGHOST=127.0.0.1', 'PGPORT=55432', 'PGDATABASE=fleet_prod', 'PGUSER=postgres',
    'PGPASSWORD=' + password, 'FLEET_CONCURRENCY=2', 'FLEET_ARTIFACT_DIR=/var/lib/voice-fleet/results'];
  if (mode === 'fixture' && args.length === 1) return lines.concat('FLEET_WORKER_MODE=fixture');
  if (!['claude','codex'].includes(mode) || args.length !== 6) throw Error('Expected fixture or PROVIDER REPO BRANCH IMAGE_ID NETWORK SOCKET');
  validateRepo(repo);
  validateBranch(branch);
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('Use the full local image ID');
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(network) || ['bridge','host','default','none'].includes(network)) throw Error('Invalid network');
  if (!/^\/run\/user\/[1-9]\d*\/docker\.sock$/.test(socket)) throw Error('Expected a rootless Docker socket');
  const host = 'unix://' + socket;
  const query = (type, name) => inspect(host, type, name);
  if (query('image', image)?.Id !== image) throw Error('Image unavailable');
  const net = query('network', network);
  if (net?.Name !== network || net.Internal !== true) throw Error('Worker network must be internal');
  const gateway = query('gateway', network);
  if (!gateway?.healthy || !gateway?.providers?.includes(mode)) throw Error('A healthy fleet-gateway with the selected provider enabled is required on the worker network');
  if (config.FLEET_CHECK_JSON) validateCheck(JSON.parse(config.FLEET_CHECK_JSON));
  if (config.FLEET_REPOSITORIES_JSON) {
    const catalog = JSON.parse(config.FLEET_REPOSITORIES_JSON);
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) throw Error('Invalid project catalog');
    const allowed = (config.FLEET_PROJECTS || '').split(',').map(x => x.trim()).filter(Boolean);
    if (allowed.some(name => !Object.hasOwn(catalog, name)))
      throw Error('FLEET_PROJECTS includes a name missing from FLEET_REPOSITORIES_JSON');
    for (const [name, entry] of Object.entries(catalog)) {
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(name) || !entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('Invalid project');
      validateRepo(entry.remote);
      if (entry.base !== undefined) validateBranch(entry.base);
      if (entry.check !== undefined) validateCheck(entry.check);
      if (entry.image !== undefined && (!/^sha256:[a-f0-9]{64}$/.test(entry.image) || query('image', entry.image)?.Id !== entry.image)) throw Error('Project image unavailable');
    }
  }
  const extra = [];
  for (const key of ['FLEET_REPOSITORIES_JSON', 'FLEET_CHECK_JSON']) {
    if (config[key]) {
      const value = JSON.stringify(JSON.parse(config[key]));
      if (/[\r\n]/.test(value)) throw Error('Invalid configuration');
      // Escape apostrophes within JSON so systemd sees a single quoted field.
      extra.push(key + "='" + value.replaceAll("'", "\\u0027") + "'");
    }
  }
  return lines.concat(...extra, 'FLEET_WORKER_MODE='+mode, 'FLEET_REPOSITORY='+repo, 'FLEET_BASE='+branch,
    'FLEET_WORKER_IMAGE='+image, 'FLEET_WORKER_NETWORK='+network, 'DOCKER_HOST='+host);
}

function discoverGateway(host, name, run = execFileSync) {
  const opts = { timeout: 10000, stdio: ['ignore','pipe','ignore'] };
  const network = () => JSON.parse(run('docker', ['--host', host, 'network', 'inspect', name], opts))[0];
  const ids = Object.keys(network().Containers || {});
  const matches = [];
  for (const id of ids) {
    const format = '{{with .State.Health}}{{json .Status}}{{else}}null{{end}} {{json (index .NetworkSettings.Networks ' + JSON.stringify(name) + ').Aliases}} {{range .Config.Env}}{{if or (eq . "REQUIRE_OPENAI=1") (eq . "REQUIRE_ANTHROPIC=1")}}{{println .}}{{end}}{{end}}';
    let raw;
    try { raw = run('docker', ['--host', host, 'inspect', '--type', 'container', '--format', format, id], opts).toString(); }
    catch (error) {
      if (!Object.hasOwn(network().Containers || {}, id)) continue;
      throw error;
    }
    const match = /^("[^"]*"|null) (\[[^\n]*\]|null)\s*([\s\S]*)$/.exec(raw.trim());
    if (!match) throw Error('Invalid gateway inspection result');
    if (!(JSON.parse(match[2]) || []).includes('fleet-gateway')) continue;
    const flags = match[3].split(/\s+/);
    matches.push({ healthy: JSON.parse(match[1]) === 'healthy', providers: [flags.includes('REQUIRE_OPENAI=1') && 'codex', flags.includes('REQUIRE_ANTHROPIC=1') && 'claude'].filter(Boolean) });
  }
  if (matches.length > 1) throw Error('Ambiguous fleet-gateway alias');
  return matches[0] || null;
}

function inspectDocker(host, type, name) {
  if (type === 'gateway') return discoverGateway(host, name);
  const out = execFileSync('docker', ['--host', host, type, 'inspect', name],
    { timeout: 10000, stdio: ['ignore','pipe','ignore'] });
  return JSON.parse(out)[0];
}

function generate(args) {
  const stat = fs.lstatSync('.env');
  if (!stat.isFile() || stat.mode & 0o077) throw Error('Expected private .env file');
  const cfg = parseEnv(fs.readFileSync('.env', 'utf8'));
  const lines = settings(cfg.POSTGRES_PASSWORD, args, inspectDocker, cfg);
  fs.writeFileSync('runner.env', lines.join('\n')+'\n', {flag:'wx', mode:0o600});
}
module.exports = {settings, generate, discoverGateway, inspectDocker};
if (require.main === module) {
  try { generate(process.argv.slice(2)); console.log('Created private runner.env. Install it as described in docs/RUNNER.md.'); }
  catch (e) {
    console.error(e.code === 'EEXIST' ? 'Refusing to overwrite runner.env' : e.code || e.cmd ? 'Check .env, Docker access and release directory permissions' : e.message);
    process.exitCode = 1;
  }
}

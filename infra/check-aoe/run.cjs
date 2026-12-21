'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { channel } = require('node:diagnostics_channel');
const fs = require('node:fs');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const { loadConnectors } = require('./connectors');

const socketPath = '/home/node/.config/agent-of-empires/daemon/api.sock';
const path = '/api/sessions?state=live';
let stage = 'validate disposable host';

function snapshot() {
  return new Promise((resolve, reject) => {
    http.get({ socketPath, path, agent: false, signal: AbortSignal.timeout(3000) }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        try {
          assert.equal(response.statusCode, 200);
          resolve(JSON.parse(Buffer.concat(chunks)).sessions);
        } catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await check();
    if (result) return result;
    await delay(200);
  }
  throw Error('timeout');
}

async function main() {
  assert.equal(process.getuid(), 1000);
  assert.equal(process.env.HOME, '/home/node');
  assert.deepEqual(fs.readdirSync(process.env.HOME), []);
  assert.deepEqual(fs.readdirSync('/sys/class/net'), ['lo']);
  process.umask(0o077);
  process.chdir(process.env.HOME);
  stage = 'verify release executable';
  const version = execFileSync('aoe', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  assert.match(version, /\b1\.30\.0\b/);
  // v1.30.0 may choose a built-in provider if a tool is omitted.
  const dir = '/home/node/.config/agent-of-empires';
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/config.toml', '[session.custom_agents]\nfleetfixture = "bash --noprofile --norc"\n' +
    'fleetprobe = "node /check/fixture.cjs"\n[session.agent_acp_cmd]\nfleetprobe = "node /check/fixture.cjs"\n',
    { mode: 0o600, flag: 'wx' });
  stage = 'start the private daemon';
  const daemon = spawn('aoe', ['serve', '--core-only', '--foreground'], { stdio: ['ignore', 'ignore', 'pipe'] });
  daemon.stderr.on('data', diagnostic);
  try {
    await waitFor(() => {
      assert.equal(daemon.exitCode, null);
      return fs.existsSync(socketPath) && snapshot().catch(() => false);
    });
    stage = 'check private owner socket';
    assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(socketPath).uid, process.getuid());
    assert.deepEqual(await snapshot(), []);

    // Only the upstream CLI creates sessions. The fixed custom tool is a shell:
    // both terminal rows run empty local shells in private scratch directories.
    for (const title of ['private-title', 'atlas']) {
      stage = 'create empty shell fixtures';
      const project = process.env.HOME + '/' + title;
      fs.mkdirSync(project);
      execFileSync('git', ['init', '-q', '-b', 'main', project]);
      execFileSync('aoe', ['--no-autostart', 'add', project, '--tool', 'fleetfixture',
        '--title', title, '--terminal-view', '--launch'],
        { stdio: ['ignore', 'ignore', 'pipe'], timeout: 12000 });
    }
    stage = 'wait for two live shell sessions';
    const sessions = await waitFor(async () => {
      const rows = await snapshot();
      return rows.length === 2 && rows.every(row => ['Idle', 'Running', 'Waiting'].includes(row.status)) && rows;
    });
    assert.ok(sessions.every(row => row.tool === 'fleetfixture'));
    const target = sessions.find(row => row.title === 'private-title');
    const decoy = sessions.find(row => row.title === 'atlas');
    assert.ok(target?.id && decoy?.id && target.id !== decoy.id);
    stage = 'load operator configuration';
    process.env.FLEET_CONNECTORS_FILE = '/home/node/connectors.json';
    fs.writeFileSync(process.env.FLEET_CONNECTORS_FILE, JSON.stringify({
      connectors: [{ name: 'local', driver: 'aoe', socketPath, sessions: [{ id: target.id, alias: 'atlas' }] }],
    }), { mode: 0o600, flag: 'wx' });
    const connector = loadConnectors().get('local');
    assert.ok(connector);

    // Observe the real HTTP client without replacing the socket or upstream.
    const calls = [];
    const requests = channel('http.client.request.start');
    function record({ request }) { calls.push([request.method, request.path, request.socketPath]); }
    requests.subscribe(record);
    try {
      stage = 'select the exact allowed ID despite a conflicting title';
      const state = target.status.toLowerCase();
      assert.deepEqual(await connector.listSessions(), [{ id: target.id, name: 'atlas', state, canFollowUp: false }]);
      stage = 'verify progress for the allowed ID';
      assert.deepEqual(await connector.inspectProgress(target.id), { sessionId: target.id, state, canFollowUp: false });
      stage = 'deny title and hidden ID lookups and all writes';
      for (const id of [decoy.id, 'atlas', target.title]) {
        await assert.rejects(connector.inspectProgress(id), { code: 'not-found' });
      }
      await assert.rejects(connector.sendFollowUp(target.id, {
        message: 'must never reach the shell', idempotencyKey: 'denied-1',
      }), { code: 'denied' });
      stage = 'verify only the two expected socket reads';
      assert.deepEqual(calls, [['GET', path, socketPath], ['GET', path, socketPath]]);
    } finally {
      requests.unsubscribe(record);
    }
    const ids = rows => rows.map(row => [row.id, row.title]).sort();
    assert.deepEqual(ids(await snapshot()), ids(sessions));
    console.log('PASS AoE v1.30.0: two shell sessions, exact alias and ID, two GETs and no follow-up.');
    await require('./structured.cjs')({ socketPath, snapshot, waitFor, stage: value => { stage = value; } });
  } finally {
    daemon.kill('SIGTERM');
  }
}

function diagnostic(data) {
  // Never echo daemon logs or other untrusted output into a public build.
  const text = String(data);
  for (const phrase of ['Permission denied', 'Read-only file system', 'No such file or directory',
    'Resource temporarily unavailable', 'Operation not permitted', 'invalid argument', 'unexpected argument',
    'failed to bind', 'not a git repository', 'not initialized', 'not installed', 'database is locked',
    'cannot be used with', 'panicked at', 'failed to start', 'not found', 'unsafe', 'tmux', 'trust', 'Unknown tool',
    'daemon runtime unavailable', 'daemon does not permit', 'incompatible', 'requires a', 'command',
    'not supported', 'not confirmed', 'not available', 'unavailable', 'not running', 'failed to connect',
    'could not', 'unknown profile', 'disabled', 'structured view', 'daemon URL', 'autostart', 'git', 'rejected']) {
    if (text.toLowerCase().includes(phrase.toLowerCase())) console.log('Daemon diagnostic: ' + phrase);
  }
}

main().catch(error => {
  if (error.stderr) diagnostic(error.stderr);
  console.error('AoE rehearsal failed: ' + stage);
  process.exitCode = 1;
});

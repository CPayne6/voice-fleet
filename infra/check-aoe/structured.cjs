'use strict';

// Exercise the upstream API only. Never export this probe to Fleet runtime code.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');

module.exports = async function structured({ socketPath, snapshot, waitFor, stage }) {
  assert.equal(socketPath, '/home/node/.config/agent-of-empires/daemon/api.sock');
  assert.equal(process.cwd(), '/home/node');
  assert.deepEqual(fs.readdirSync('/sys/class/net'), ['lo']);
  fs.writeFileSync('/home/node/trace', '', { flag: 'wx' });
  const events = () => fs.readFileSync('/home/node/trace', 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const prompts = () => events().filter(event => event.kind === 'prompt').map(e => [e.active, e.marker]);

  async function create(title, parent) {
    stage('create structured ' + title);
    const project = '/home/node/' + title;
    fs.mkdirSync(project);
    execFileSync('git', ['init', '-q', '-b', 'main', project]);
    execFileSync('aoe', ['--no-autostart', 'add', project, '--title', title,
      '--tool', 'fleetprobe', '--agent', 'fleetprobe', ...(parent ? ['--parent', parent] : [])],
    { stdio: ['ignore', 'ignore', 'pipe'], timeout: 12000 });
    const row = await waitFor(async () => (await snapshot()).find(row => row.title === title));
    assert.equal(row.tool, 'fleetprobe');
    assert.equal(row.view, 'structured');
    assert.equal(row.project_path, project);
    assert.ok(row.id);
    return row.id;
  }
  const manager = await create('manager');
  const child = await create('child', manager);
  assert.notEqual(child, manager);
  const current = async () => (await snapshot()).find(row => row.id === child);
  assert.equal((await current()).parent_session_id, manager);

  function request(method, operation, body) {
    return new Promise((resolve, reject) => {
      const req = http.request({ socketPath, method, agent: false, signal: AbortSignal.timeout(15000),
        path: '/api/sessions/' + encodeURIComponent(child) + '/' + operation,
        headers: { 'Content-Type': 'application/json', Host: 'localhost' },
      }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const status = response.statusCode;
          console.log('Fixture ' + method + ' ' + operation + ' HTTP ' + status);
          let json;
          try { json = JSON.parse(Buffer.concat(chunks)); } catch { /* empty or text body */ }
          resolve({ status, code: response.headers['aoe-error-code'], json });
        });
      });
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  }
  const prompt = (text, prompt_id = text) => request('POST', 'acp/prompt', { text, prompt_id, no_revive: true });
  const spawn = async () => {
    const result = await request('POST', 'acp/spawn', { agent: 'fleetprobe' });
    assert.equal(result.status, 200);
    assert.equal(result.json.session_id, child);
  };
  const stop = async () => {
    assert.equal((await request('DELETE', 'acp')).status, 204);
  };

  stage('start ACP and identify child conversation');
  // aoe add starts a structured worker automatically. A second spawn races it.
  for (const name of ['manager', 'child']) {
    stage('confirm structured worker handshake for ' + name);
    await waitFor(() => events().some(e => e.kind === 'new' && e.active === name + '-original'));
  }
  await waitFor(async () => (await current()).status === 'Idle');
  stage('send one prompt to child only');
  const first = await prompt('hold');
  assert.equal(first.status, 202);
  assert.equal(first.json.disposition, 'sent');
  await waitFor(() => prompts().length);
  assert.deepEqual(prompts(), [['child-original', 'hold']]);
  stage('deduplicate the in-flight prompt');
  const retry = await prompt('hold');
  assert.equal(retry.status, 202);
  assert.equal(retry.json.disposition, 'replayed');
  stage('queue one follow-up on the active non-steerable worker');
  await waitFor(async () => (await current()).status === 'Running');
  const follow = await prompt('follow');
  assert.equal(follow.status, 202);
  assert.equal(follow.json.disposition, 'queued');
  const duplicate = await prompt('follow');
  assert.equal(duplicate.status, 202);
  assert.equal(duplicate.json.disposition, 'replayed');
  assert.equal(duplicate.json.outcome, 'queued');
  assert.deepEqual(prompts(), [['child-original', 'hold']]);
  fs.writeFileSync('/home/node/child/release', '');
  stage('drain the queued follow-up into the same ACP conversation');
  await waitFor(() => prompts().length === 2);
  await waitFor(async () => (await current()).status === 'Idle');
  assert.deepEqual(prompts(), [['child-original', 'hold'], ['child-original', 'follow']]);
  console.log('PASS exact ACP child, active follow-up queued and both prompt IDs delivered once.');

  stage('characterize the ignored child precondition');
  const ignored = await request('PATCH', 'ignored', { ignored: true });
  assert.ok(ignored.status >= 200 && ignored.status < 300);
  await waitFor(async () => (await current()).ignored_at != null);
  const ignoredResponse = await prompt('ignored');
  assert.equal(ignoredResponse.status, 202);
  await waitFor(() => prompts().length === 3);
  await waitFor(async () => {
    const row = await current();
    return row.ignored_at == null && row.status === 'Idle';
  });
  assert.deepEqual(prompts()[2], ['child-original', 'ignored']);
  console.log('LIMIT: AoE HTTP no_revive accepted the ignored target and cleared Ignore.');

  stage('reject a new prompt after explicit stop');
  await stop();
  const stopped = await prompt('stopped');
  assert.equal(stopped.status, 409);
  assert.equal(stopped.code, 'no_revive');
  const replay = await prompt('hold');
  assert.equal(replay.status, 202);
  assert.equal(replay.json.disposition, 'replayed');
  await delay(500);
  assert.equal(prompts().length, 3);
  assert.equal(events().filter(e => e.project.endsWith('/child')).length, 4);
  console.log('PASS stopped worker refused a fresh prompt and replayed the prior ID without restarting.');

  stage('confirm successful session load preserves identity');
  await spawn();
  await waitFor(() => events().some(e => e.kind === 'loaded' && e.active === 'child-original'));
  assert.equal((await prompt('resumed')).status, 202);
  await waitFor(() => prompts().length === 4);
  assert.deepEqual(prompts()[3], ['child-original', 'resumed']);
  console.log('PASS explicit restart resumed the same ACP conversation.');

  await waitFor(async () => (await current()).status === 'Idle');
  stage('characterize refused load and session replacement');
  await stop();
  fs.writeFileSync('/home/node/child/reject', '');
  await spawn();
  await waitFor(() => events().some(e => e.kind === 'rejected' && e.active === 'child-original'));
  await waitFor(() => events().some(e => e.kind === 'new' && e.active === 'child-replacement'));
  assert.equal((await current()).id, child);
  assert.equal(prompts().length, 4);
  stage('confirm the retained reset event without exposing transcript content');
  await waitFor(async () => {
    const result = await request('GET', 'acp/replay?view=retained');
    assert.equal(result.status, 200);
    return result.json.frames.some(frame => frame.event?.SessionContextReset);
  });
  assert.deepEqual(prompts(), ['hold', 'follow', 'ignored', 'resumed'].map(text => ['child-original', text]));
  console.log('LIMIT: refused load replaced the conversation under the same AoE ID with a retained reset event.');
};

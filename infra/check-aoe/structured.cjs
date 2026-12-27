'use strict';

// This container has a disposable home and no network. No live provider credentials.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { channel } = require('node:diagnostics_channel');
const fs = require('node:fs');
const { connectorsFromSettings } = require('./connectors');

module.exports = async function structured({ socketPath, snapshot, waitFor, stage }) {
  assert.equal(socketPath, '/home/node/.config/agent-of-empires/daemon/api.sock');
  assert.equal(process.cwd(), '/home/node');
  assert.deepEqual(fs.readdirSync('/sys/class/net'), ['lo']);
  const path = '/home/node/child';
  const stateDirectory = '/home/node/ledger';
  fs.mkdirSync(stateDirectory, {mode: 0o700});
  fs.mkdirSync(path);
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  fs.writeFileSync('/home/node/trace', '', { flag: 'wx' });
  const events = () => fs.readFileSync('/home/node/trace', 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const profile = (await snapshot())[0].profile;
  const settings = { connectors: [{ name: 'local', driver: 'aoe-environment', socketPath, profile, stateDirectory,
    projects: [{ name: 'atlas', path, tool: 'fleetprobe' }], allowProvision: true }] };
  const manager = connectorsFromSettings(settings).get('local');
  assert.equal(manager.capabilities.canProvision, true);
  assert.equal(manager.capabilities.canFollowUp, false);
  const command = {project:'atlas', name:'child', idempotencyKey:'empty-1'};
  const requests = channel('http.client.request.start');
  const calls = [];
  const record = ({request}) => calls.push([request.method, request.path, request.socketPath]);
  requests.subscribe(record);
  let receipt;
  try {
    stage('provision an empty ACP environment');
    receipt = await manager.provisionSession(command);
    assert.equal(receipt.idempotencyKey, command.idempotencyKey);
    assert.ok(receipt.sessionId);
    stage('deny discovery and agent operations through a manager');
    assert.deepEqual(await manager.listSessions(), []);
    await assert.rejects(manager.inspectProgress(receipt.sessionId), {code:'denied'});
    await assert.rejects(manager.sendFollowUp(receipt.sessionId, {message:'denied',idempotencyKey:'denied-1'}), {code:'denied'});
    stage('reject repeated provisioning across a reconnect');
    const fresh = connectorsFromSettings(settings).get('local');
    await assert.rejects(fresh.provisionSession(command), {code:'conflict'});
    assert.deepEqual(calls, [
      ['GET', '/api/sessions?state=live', socketPath],
      ['POST', '/api/sessions', socketPath],
      ['GET', '/api/sessions?state=live', socketPath],
    ]);
  } finally {
    requests.unsubscribe(record);
  }
  stage('verify the real daemon started just one empty structured worker');
  await waitFor(() => events().some(e => e.kind === 'new'));
  const rows = (await snapshot()).filter(row => row.project_path === path);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, receipt.sessionId);
  assert.equal(rows[0].title, 'child');
  assert.equal(rows[0].view, 'structured');
  assert.equal(rows[0].tool, 'fleetprobe');
  assert.equal(rows[0].yolo_mode, false);
  assert.deepEqual(events().map(e => e.kind), ['new']);
  console.log('PASS empty structured provisioning, no prompts, no duplicate worker.');
};

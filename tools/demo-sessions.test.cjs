'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const test = require('node:test');
const { backend, connect } = require('./demo-sessions.cjs');

function run(commands) {
  const child = spawnSync(process.execPath, [join(__dirname, 'demo-sessions.cjs')], {
    input: commands.join('\n') + '\n', encoding: 'utf8', timeout: 15000, windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, FLEET_CONNECTORS_FILE: 'must-never-load-this-file' },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  assert.doesNotMatch(child.stdout, /must-never-load-this-file|Bearer |127\.0\.0\.1/);
  return child.stdout;
}

test('identical aliases route to the exact running provider and replay the log in order', () => {
  const output = run([
    '/log', 'list sessions on cloud', 'list sessions on lab',
    'check session atlas on cloud', 'check session atlas on lab',
    'tell session atlas on lab to ignore this',
    'tell session atlas on cloud to Check the LOGIN form',
    '/swap', 'tell session atlas on cloud to ignore this',
    'tell session atlas on lab to Run tests', '/log', '/quit',
    'tell session atlas on lab to ignore this too',
  ]);
  for (const line of [
    'No simulated deliveries.', 'Sessions on cloud: atlas.', 'Sessions on lab: atlas.',
    'Session atlas on cloud is running.', 'Session atlas on lab is waiting. Follow-ups are disabled.',
    'Follow-ups are disabled for atlas on lab.', 'Instruction accepted for atlas on cloud.',
    'Follow-ups are disabled for atlas on cloud.', 'Instruction accepted for atlas on lab.',
  ]) assert.ok(output.includes(line), line);
  const cloud = 'Delivered 1 {"connector":"cloud","sessionId":"cloud/atlas-17","message":"Check the LOGIN form"}';
  const lab = 'Delivered 2 {"connector":"lab","sessionId":"lab/atlas-42","message":"Run tests"}';
  assert.deepEqual(output.split(/\r?\n/).filter(line => line.startsWith('Delivered ')), [cloud, lab, cloud, lab]);
});

test('ambiguous, local, unconfigured and sensitive requests cannot write, and EOF exits', () => {
  const output = run([
    'tell session atlas to test', 'queue a job to test', 'tell session atlas on missing to test',
    'tell session beta on cloud to test', 'tell session atlas on cloud to approve',
    'tell session atlas on cloud to delete the repository', '/log',
  ]);
  assert.equal(output.match(/Local jobs are disabled/g)?.length, 2);
  assert.match(output, /Unknown connector\./);
  assert.match(output, /No session named beta on cloud\./);
  assert.match(output, /The connector rejected the follow-up/);
  assert.match(output, /This instruction cannot be sent/);
  assert.match(output, /No simulated deliveries\.\s*$/);
  assert.doesNotMatch(output, /Delivered |Instruction accepted/);
});

test('a reconnect does not transfer a grant or replay past messages to a replacement session', () => {
  const output = run([
    'tell session atlas on cloud to First',
    '/replace cloud', '/reconnect', 'list sessions on cloud', 'check session atlas on cloud',
    'tell session atlas on cloud to Second', '/swap', 'tell session atlas on lab to Third',
    '/replace lab', '/reconnect', 'tell session atlas on lab to Fourth',
  ]);
  assert.match(output, /No unambiguous session names on cloud\./);
  assert.equal(output.match(/No session named atlas on cloud\./g)?.length, 2);
  assert.match(output, /No session named atlas on lab\./);
  assert.deepEqual(output.split(/\r?\n/).filter(line => line.startsWith('Delivered ')), [
    'Delivered 1 {"connector":"cloud","sessionId":"cloud/atlas-17","message":"First"}',
    'Delivered 2 {"connector":"lab","sessionId":"lab/atlas-42","message":"Third"}',
  ]);
});

async function pair(t) {
  // Even the opaque ID is identical across the two independently authorized providers.
  const cloud = backend('cloud', 'same/id', 'running');
  const lab = backend('lab', 'same/id', 'running');
  for (const { server } of [cloud, lab]) t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const settings = [await cloud.start(), await lab.start()];
  return { cloud, lab, settings };
}

test('duplicate connector names or aliases fail at setup, while separate namespaces stay distinct', async t => {
  const { cloud, lab, settings } = await pair(t);
  const [a, b] = settings;
  const [atlas] = a.sessions;
  for (const invalid of [
    [a, { ...b, name: a.name }],
    [{ ...a, sessions: [atlas, { ...atlas, id: 'other' }] }],
    [{ ...a, sessions: [atlas, { ...atlas, alias: 'other' }] }],
  ]) assert.throws(() => connect(invalid), { code: 'invalid-config' });

  const ask = connect(settings);
  assert.match(await ask('tell session atlas to test'), /Local jobs are disabled/);
  assert.equal(await ask('tell session atlas on lab to test'), 'Instruction accepted for atlas on lab.');
  assert.deepEqual(cloud.provider.deliveries, []);
  assert.deepEqual(lab.provider.deliveries.map(d => [d.sessionId, d.message]), [['same/id', 'test']]);
});

test('revocation or replacement after the final read refuses delivery without retry or fallback', async t => {
  const { cloud, lab, settings } = await pair(t);
  const { provider, row } = cloud;
  const accept = provider.acceptIfGeneration.bind(provider);
  const attempts = [];
  let revoke = true;
  provider.acceptIfGeneration = request => {
    attempts.push([request.sessionId, request.message]);
    if (revoke) provider.authorized = false;
    else row.generation = 'replacement';
    return accept(request);
  };
  const ask = connect(settings);
  assert.equal(await ask('tell session atlas on cloud to First'), 'The connector rejected the follow-up for atlas on cloud.');
  revoke = false;
  provider.authorized = true;
  assert.match(await ask('tell session atlas on cloud to Second'), /^Delivery could not be confirmed\./);
  const reconnected = connect(settings);
  assert.equal(await reconnected('tell session atlas on cloud to Third'), 'No session named atlas on cloud.');
  assert.deepEqual(attempts, [['same/id', 'First'], ['same/id', 'Second']]);
  assert.deepEqual(provider.deliveries, []);
  assert.deepEqual(lab.provider.deliveries, []);
});

test('a rebound grant cannot transfer reads or steering to a replacement on reconnect', async t => {
  const { cloud, lab, settings } = await pair(t);
  const [config] = settings;
  for (const expectedGeneration of [null, false, '', ' ', 'line\nbreak', 'x'.repeat(257)]) {
    const sessions = [{ ...config.sessions[0], expectedGeneration }];
    assert.throws(() => connect([{ ...config, sessions }]), { code: 'invalid-config' });
  }
  const ask = connect(settings);
  assert.equal(await ask('tell session atlas on cloud to First'), 'Instruction accepted for atlas on cloud.');
  cloud.row.generation = cloud.grant.sessions[0].generation = 'NEW';
  const reconnected = connect(settings);
  assert.equal(await reconnected('list sessions on cloud'), 'No unambiguous session names on cloud.');
  assert.equal(await reconnected('check session atlas on cloud'), 'No session named atlas on cloud.');
  assert.equal(await reconnected('tell session atlas on cloud to Second'), 'No session named atlas on cloud.');
  assert.deepEqual(cloud.provider.deliveries.map(d => [d.generation, d.message]), [['original', 'First']]);
  assert.deepEqual(lab.provider.deliveries, []);
  assert.equal(await reconnected('list sessions on lab'), 'Sessions on lab: atlas.');
  assert.equal(await reconnected('check session atlas on lab'), 'Session atlas on lab is running.');
  assert.equal(await reconnected('tell session atlas on lab to Third'), 'Instruction accepted for atlas on lab.');
  assert.deepEqual(lab.provider.deliveries.map(d => d.message), ['Third']);
});

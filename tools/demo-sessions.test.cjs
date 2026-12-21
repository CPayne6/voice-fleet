'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const test = require('node:test');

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

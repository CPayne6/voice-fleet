import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, WakeGate } from './commands';

test('recognizes explicit plugin phrases and normalizes each spoken slug', () => {
  assert.deepEqual(parseCommand(' List Plugins! '), { kind: 'plugin-list' });
  assert.deepEqual(parseCommand('List plug-ins.'), { kind: 'plugin-list' });
  assert.deepEqual(parseCommand('Describe plug-in work'), { kind: 'plugin-describe', plugin: 'work' });
  assert.deepEqual(parseCommand('Describe Plugin WORK-Bench.'), { kind: 'plugin-describe', plugin: 'work-bench' });
  assert.deepEqual(parseCommand('Ask WORK for STATUS of ATLAS-2?'), {
    kind: 'plugin-query', plugin: 'work', action: 'status', target: 'atlas-2',
  });
  const max = 'a'.repeat(32);
  assert.deepEqual(parseCommand(`ask ${max} for ${max} of ${max}`), {
    kind: 'plugin-query', plugin: max, action: max, target: max,
  });
  assert.deepEqual(parseCommand('queue job update the plugin list'), { kind: 'queue', goal: 'update the plugin list' });
});

test('connected app discovery requires a complete list or single-name description', () => {
  assert.deepEqual(parseCommand('List connected apps'), { kind: 'plugin-list' });
  assert.deepEqual(parseCommand('Describe app work.'), { kind: 'plugin-describe', plugin: 'work' });
  assert.deepEqual(parseCommand('Describe app HOME-2'), { kind: 'plugin-describe', plugin: 'home-2' });
  for (const input of ['list apps', 'list connected apps and check status', 'describe app',
    'describe app work and queue job fix it', 'describe app work lab', 'describe app work-']) {
    assert.deepEqual(parseCommand(input), { kind: 'unknown' }, input);
  }
});

test('rejects malformed or qualified plugin commands as a whole', () => {
  const oversized = 'a'.repeat(33);
  for (const input of [
    'list plugins and check status',
    'list plug-ins and check status',
    'list pluggins',
    'describe plug-in work and queue job fix it',
    'describe plug in work',
    'describe plug--in work',
    'describe pludgeon work',
    'describe plugin work-bench and queue job fix it',
    'describe plugin work lab',
    `describe plugin ${oversized}`,
    'ask work for status',
    'ask work lab for status of atlas',
    'ask work for read status of atlas',
    'ask work for status of atlas on cloud',
    'ask work for status of atlas; queue job fix it',
    'ask work for status of atlas and lab',
    'ask work for status of atlas-',
    'ask -work for status of atlas',
    'ask work for 1status of atlas',
    'ask work for status of atlas_2',
    `ask ${oversized} for status of atlas`,
    `ask work for ${oversized} of atlas`,
    `ask work for status of ${oversized}`,
  ]) {
    assert.deepEqual(parseCommand(input), { kind: 'unknown' }, input);
  }
});

test('spoken task numbers stay explicit and ambiguous targets are rejected',()=>{
  assert.deepEqual(parseCommand('Tell task two, check login.'),{kind:'steer',task:2,message:'check login.'});
  assert.equal(parseCommand('tell task 0 change it').kind,'unknown');
  assert.equal(parseCommand('tell task too change it').kind,'unknown');
  assert.equal(parseCommand('tell task 9007199254740993 change it').kind,'unknown');
});

test('handles a Whisper dash and cue homophone only in an explicit job request', () => {
  const gate = new WakeGate();
  const spoken = gate.receive(' Fleet - Cue a job to fix the login form.','Fleet');
  assert.deepEqual(parseCommand(spoken!), {kind:'queue',goal:'fix the login form.'});
  assert.equal(parseCommand('cue the music').kind,'unknown');
  assert.equal(gate.receive('Fleeting thoughts','Fleet'),null);
});

test('parses explicit queue commands while preserving the goal', () => {
  assert.deepEqual(parseCommand('Queue job Fix Login'), { kind: 'queue', goal: 'Fix Login' });
  assert.deepEqual(parseCommand('queue a job to Review API'), { kind: 'queue', goal: 'Review API' });
  assert.deepEqual(parseCommand('queue job ' + 'x'.repeat(2000)), { kind: 'queue', goal: 'x'.repeat(2000) });
});

test('recognizes explicit controls', () => {
  for (const [input, kind] of Object.entries({ 'check status': 'status', 'what finished': 'digest', 'snooze updates': 'snooze', 'stop speaking': 'stop', 'live mode': 'live', 'digest mode': 'batch' })) {
    assert.deepEqual(parseCommand(input), { kind });
  }
});

test('rejects empty, oversized, ambiguous and administrative commands', () => {
  for (const input of ['', 'queue job', 'queue a job to ', 'queue job ' + 'x'.repeat(2001), 'approve', 'delete all jobs', 'check status and approve', 'stop']) {
    assert.deepEqual(parseCommand(input), { kind: 'unknown' });
  }
});

test('wake gate matches leading phrase and consumes one follow-up', () => {
  const gate = new WakeGate();
  assert.equal(gate.receive('Potatoes, check status', 'Potatoes', 0), 'check status');
  assert.equal(gate.receive('potatoesque check status', 'Potatoes', 0), null);
  assert.equal(gate.receive('Potatoes!', 'Potatoes', 100), '');
  assert.equal(gate.receive('check status', 'Potatoes', 8100), 'check status');
  assert.equal(gate.receive('check status', 'Potatoes', 8101), null);
  assert.equal(gate.receive('Potatoes', 'Potatoes', 10000), '');
  assert.equal(gate.receive('check status', 'Potatoes', 18001), null);
  assert.equal(gate.receive('Packet Panda', 'Packet Panda', 20000), '');
  assert.equal(gate.receive('check status', 'Potatoes', 20001), null);
  assert.equal(gate.receive('anything', '', 20002), null);
  gate.reset();
  assert.equal(gate.receive('Packet Panda: live mode', 'Packet Panda', 20003), 'live mode');
});

test('nonqueue commands tolerate final punctuation', () => {
  assert.deepEqual(parseCommand('Check status?'), { kind: 'status' });
  assert.deepEqual(parseCommand('queue job Fix it.'), { kind: 'queue', goal: 'Fix it.' });
});

test('parses task steering without accepting empty instructions', () => {
  assert.deepEqual(parseCommand('tell the agent focus on tests'), { kind: 'steer', message: 'focus on tests' });
  assert.deepEqual(parseCommand('tell task 2 check the layout'), { kind: 'steer', task: 2, message: 'check the layout' });
  assert.deepEqual(parseCommand('tell the agent '), { kind: 'unknown' });
  for (const [spoken,task] of [['eleven',11],['nineteen',19],['twenty',20],['thirty five',35],['ninety-nine',99],['120',120]]) {
    assert.deepEqual(parseCommand('Tell task number '+spoken+', Run tests'), {kind:'steer',task,message:'Run tests'});
  }
  for (const value of ['one hundred fix it','twenty two','two or three fix it','two and task four fix it','zero fix it','12 13 fix it','forty 2 fix it']) {
    assert.deepEqual(parseCommand('tell task '+value),{kind:'unknown'});
  }
});
test('named projects never fall back to the default for malformed selectors', () => {
  assert.deepEqual(parseCommand('Queue project Atlas to fix tests'),{kind:'queue',project:'atlas',goal:'fix tests'});
  assert.deepEqual(parseCommand('Q Project Atlas to fix tests'),{kind:'queue',project:'atlas',goal:'fix tests'});
  assert.deepEqual(parseCommand('queue job for project atlas to review'),{kind:'queue',project:'atlas',goal:'review'});
  for(const input of ['queue job for project ../bad to fix','queue project atlas','queue job for project atlas']) {
    assert.deepEqual(parseCommand(input),{kind:'unknown'});
  }
});

test('project discovery requires an exact read-only command after the wake phrase', () => {
  const gate = new WakeGate();
  assert.equal(gate.receive('list projects', 'Fleet'), null);
  for (const text of ['Fleet, list projects', 'Fleet, what projects are available?']) {
    assert.deepEqual(parseCommand(gate.receive(text, 'Fleet')!), {kind:'projects'});
  }
  for (const text of ['list projects and queue a job', 'what projects are available to delete', 'project list', 'queue job list projects']) {
    assert.notEqual(parseCommand(text).kind, 'projects');
  }
  assert.equal(parseCommand('queue project atlas to list projects').kind, 'queue');
});

test('routes explicit suffix projects and rejects malformed selectors', () => {
  assert.deepEqual(parseCommand('queue a job to fix the login form on project Atlas'), {kind:'queue',goal:'fix the login form',project:'atlas'});
  assert.deepEqual(parseCommand('cue job check tests on project web-app.'), {kind:'queue',goal:'check tests',project:'web-app'});
  for (const input of ['queue a job to project atlas fix login', 'queue a job for project', 'queue a job to project', 'queue a job to fix login on project', 'queue a job to fix login on project ../bad', 'queue a job to fix login on project atlas and project web', 'queue a job to fix login on project atlas on project web']) {
    assert.deepEqual(parseCommand(input), {kind:'unknown'}, input);
  }
  assert.deepEqual(parseCommand('queue a job to fix the login form'), {kind:'queue',goal:'fix the login form'});
  assert.deepEqual(parseCommand('queue job review project documentation'), {kind:'queue',goal:'review project documentation'});
});

test('project steering requires an explicit valid alias and instruction', () => {
  assert.deepEqual(parseCommand('Tell project Atlas to fix login'), {kind:'steer',project:'atlas',message:'fix login'});
  for (const input of ['tell project', 'tell project atlas', 'tell project atlas to ', 'tell project ../bad to fix login', 'tell project atlas fix login', 'tell project atlas to fix login on project web']) assert.deepEqual(parseCommand(input), {kind:'unknown'}, input);
  assert.deepEqual(parseCommand('tell task 2 fix login'), {kind:'steer',task:2,message:'fix login'});
});

test('wake dashes and project selectors remain unambiguous', () => {
  const gate = new WakeGate();
  assert.equal(gate.receive('Fleet\u2014check status', 'Fleet'), 'check status');
  assert.equal(gate.receive('Fleet\u2013check status', 'Fleet'), 'check status');
  assert.deepEqual(parseCommand('queue a job to fix login for project atlas'), {kind:'queue',goal:'fix login',project:'atlas'});
  assert.deepEqual(parseCommand('queue project atlas to fix login on project web'), {kind:'unknown'});
  assert.deepEqual(parseCommand('queue job for project atlas to fix login for project web'), {kind:'unknown'});
  assert.deepEqual(parseCommand('queue a job to fix login for project'), {kind:'unknown'});
});

test('generic and numbered steering reject conflicting project selectors', () => {
  for (const input of ['tell the agent fix login on project atlas', 'tell task one fix login for project atlas', 'tell task 2 fix login on project']) assert.deepEqual(parseCommand(input), {kind:'ambiguous-project'}, input);
  assert.deepEqual(parseCommand('tell the agent review project documentation'), {kind:'steer',message:'review project documentation'});
  assert.deepEqual(parseCommand('tell task one fix login'), {kind:'steer',task:1,message:'fix login'});
});

test('named session commands select exactly one normalized slug or positive session number', () => {
  assert.deepEqual(parseCommand('Start session Login-Flow on project Atlas to Review the form.'), {
    kind: 'session-start', name: 'login-flow', project: 'atlas', goal: 'Review the form.',
  });
  assert.deepEqual(parseCommand('start session login to review the form'), {
    kind: 'session-start', name: 'login', goal: 'review the form',
  });
  assert.deepEqual(parseCommand('list sessions.'), { kind: 'session-list' });
  assert.deepEqual(parseCommand('check session LOGIN.'), { kind: 'session-status', session: { name: 'login' } });
  assert.deepEqual(parseCommand('check session 42'), { kind: 'session-status', session: { sessionNumber: 42 } });
  assert.deepEqual(parseCommand('check session one'), { kind: 'session-status', session: { name: 'one' } });
  assert.deepEqual(parseCommand('tell session number twenty one to Check the layout'), {
    kind: 'session-steer', session: { sessionNumber: 21 }, message: 'Check the layout',
  });
  assert.deepEqual(parseCommand('tell session LOGIN to check the layout'), {
    kind: 'session-steer', session: { name: 'login' }, message: 'check the layout',
  });
});

test('invalid or conflicting session selectors cannot become ordinary queue or steer commands', () => {
  for (const input of [
    'start session 1 to review', 'start session login--flow to review',
    'start session login on project ../other to review', 'start session login on project atlas to review on project web',
    'start session login to ', 'start session login to '+ 'x'.repeat(2001),
    'list sessions and approve', 'check session login and layout', 'check session 0', 'check session \u212Aelvin',
    'check session 9007199254740993', 'check session number one hundred',
    'tell session login or layout to check the form', 'tell session login to check the form for project web',
    'tell session login to check the form on session other', 'tell session 1 to '+ 'x'.repeat(2001),
    'resume session login', 'approve session login',
  ]) assert.deepEqual(parseCommand(input), { kind: 'unknown' }, input);
});
test('connector qualifiers produce distinct commands with exact normalized names', () => {
  assert.deepEqual(parseCommand('List sessions on Cloud-West.'), {
    kind: 'connector-session-list', connector: 'cloud-west',
  });
  assert.deepEqual(parseCommand('Check session Atlas on Cloud?'), {
    kind: 'connector-session-status', connector: 'cloud', name: 'atlas',
  });
  assert.deepEqual(parseCommand('Tell session Atlas on Lab to Review the form.'), {
    kind: 'connector-session-steer', connector: 'lab', name: 'atlas', message: 'Review the form.',
  });
  assert.deepEqual(parseCommand('tell session atlas to focus on login'), {
    kind: 'session-steer', session: { name: 'atlas' }, message: 'focus on login',
  });
});

test('malformed connector targets are rejected without selecting a local session', () => {
  for (const input of [
    'list sessions on', 'list sessions on cloud or lab', 'list sessions on ../cloud',
    'check session atlas on cloud on lab', 'check session atlas on cloud--west',
    'check session number two on cloud', 'check session atlas on clKud',
    'tell session atlas on cloud', 'tell session atlas on cloud to ',
    'tell session atlas on cloud and lab to review',
    'tell session atlas on cloud to review for connector lab',
    'tell session atlas on cloud to '+ 'x'.repeat(2001),
    'start session atlas on cloud to review',
  ]) assert.deepEqual(parseCommand(input), {kind:'unknown'}, input);
});

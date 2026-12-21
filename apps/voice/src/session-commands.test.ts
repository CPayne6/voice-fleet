import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleTranscript, type ControlTransport } from './commands';

const payload = (text: string) => new TextEncoder().encode(JSON.stringify({ type: 'transcript', text }));

test('spoken session commands only use explicit session transports', async () => {
  const calls: unknown[] = [];
  const control: ControlTransport = {
    async status() { assert.fail('Unexpected task status'); },
    async queue() { assert.fail('Unexpected unscoped queue'); },
    async steer() { assert.fail('Unexpected unscoped steer'); },
    async createSession(requestId, name, goal, project) {
      assert.match(requestId, /^[a-f0-9-]{36}$/);
      calls.push(['start', name, goal, project]); return 'Session 8 queued.';
    },
    async listSessions() { calls.push(['list']); return 'Session 8, login.'; },
    async sessionStatus(session) { calls.push(['status', session]); return 'Session 8 is queued.'; },
    async steerSession(requestId, session, message) {
      assert.match(requestId, /^[a-f0-9-]{36}$/);
      calls.push(['steer', session, message]); return 'Instruction queued.';
    },
  };

  assert.equal(await handleTranscript(payload('start session Login on project Atlas to review the form'), control), 'Session 8 queued.');
  assert.equal(await handleTranscript(payload('list sessions'), control), 'Session 8, login.');
  assert.equal(await handleTranscript(payload('check session number eight'), control), 'Session 8 is queued.');
  assert.equal(await handleTranscript(payload('tell session login to check the layout'), control), 'Instruction queued.');
  assert.equal(await handleTranscript(payload('tell session login and other to check the layout'), control), 'That command is not supported here.');
  assert.deepEqual(calls, [
    ['start', 'login', 'review the form', 'atlas'], ['list'], ['status', { sessionNumber: 8 }],
    ['steer', { name: 'login' }, 'check the layout'],
  ]);
});

test('a transport without sessions never falls back to regular jobs', async () => {
  const transport: ControlTransport = {
    async status() { assert.fail('Unexpected task status'); },
    async queue() { assert.fail('Unexpected unscoped queue'); },
    async steer() { assert.fail('Unexpected unscoped steer'); },
  };
  for (const input of ['start session login to review', 'list sessions', 'check session 8', 'tell session login to check']) {
    assert.equal(await handleTranscript(payload(input), transport), 'Named sessions are unavailable here.');
  }
});

test('connector voice disambiguates the same session name and never uses local callbacks', async () => {
  const backends = new Map([
    ['cloud', { name: 'atlas', status: 'waiting', followUps: [] as string[] }],
    ['lab', { name: 'atlas', status: 'running', followUps: [] as string[] }],
  ]);
  const requestIds: string[] = [];
  const localCalls: string[] = [];
  const control: ControlTransport = {
    async status() { localCalls.push('task-status'); return ''; },
    async queue() { localCalls.push('task-queue'); },
    async steer() { localCalls.push('task-steer'); return true; },
    async listSessions() { localCalls.push('session-list'); return 'Local atlas.'; },
    async sessionStatus() { localCalls.push('session-status'); return 'Local atlas.'; },
    async steerSession() { localCalls.push('session-steer'); return 'Local instruction.'; },
    async listConnectorSessions(connector) {
      const backend = backends.get(connector);
      return backend ? connector+': '+backend.name+'.' : 'Unknown connector.';
    },
    async connectorSessionStatus(connector, name) {
      const backend = backends.get(connector);
      if (!backend) return 'Unknown connector.';
      return backend.name === name ? connector+': '+backend.status+'.' : 'Unknown session on this connector.';
    },
    async steerConnectorSession(requestId, connector, name, message) {
      const backend = backends.get(connector);
      if (!backend) return 'Unknown connector.';
      if (backend.name !== name) return 'Unknown session on this connector.';
      requestIds.push(requestId);
      backend.followUps.push(message);
      return 'Instruction sent on '+connector+'.';
    },
  };
  const ask = (text: string) => handleTranscript(payload(text), control);

  assert.equal(await ask('list sessions on cloud'), 'cloud: atlas.');
  assert.equal(await ask('list sessions on lab'), 'lab: atlas.');
  assert.equal(await ask('check session atlas on Cloud'), 'cloud: waiting.');
  assert.equal(await ask('check session atlas on Lab'), 'lab: running.');
  assert.equal(await ask('tell session atlas on cloud to check the layout'), 'Instruction sent on cloud.');
  assert.equal(await ask('tell session atlas on lab to check the form'), 'Instruction sent on lab.');
  assert.equal(await ask('list sessions on cloud-backup'), 'Unknown connector.');
  assert.equal(await ask('check session atlas on unknown'), 'Unknown connector.');
  assert.equal(await ask('tell session atlas on unknown to check the form'), 'Unknown connector.');
  assert.equal(await ask('tell session atl on cloud to check the form'), 'Unknown session on this connector.');
  assert.equal(await ask('tell session atlas on cloud or lab to check the form'), 'That command is not supported here.');
  assert.deepEqual(backends.get('cloud')?.followUps, ['check the layout']);
  assert.deepEqual(backends.get('lab')?.followUps, ['check the form']);
  assert.equal(new Set(requestIds).size, 2);
  requestIds.forEach(id => assert.match(id, /^[a-f0-9-]{36}$/));
  assert.deepEqual(localCalls, []);

  assert.equal(await ask('check session atlas'), 'Local atlas.');
  assert.deepEqual(localCalls, ['session-status']);
});

test('connector voice handles missing or failed transport without using local sessions', async () => {
  const control: ControlTransport = {
    async status() { assert.fail('Unexpected local task status'); },
    async queue() { assert.fail('Unexpected local task queue'); },
    async listSessions() { assert.fail('Unexpected local session list'); },
    async sessionStatus() { assert.fail('Unexpected local session status'); },
    async steerSession() { assert.fail('Unexpected local session steering'); },
  };
  for (const input of ['list sessions on cloud', 'check session atlas on cloud', 'tell session atlas on cloud to review']) {
    assert.equal(await handleTranscript(payload(input), control), 'Connector sessions are unavailable here.');
  }
  assert.equal(await handleTranscript(payload('check session atlas on cloud'), {
    ...control, async connectorSessionStatus() { throw Error('unavailable upstream'); },
  }), 'The control service is unavailable.');
});
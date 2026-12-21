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

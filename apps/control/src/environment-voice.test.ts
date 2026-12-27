import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, WakeGate } from '@fleet/core';
import type { SessionConnector, StartSession, FollowUp, ExternalSession } from '@fleet/core/dist/session-connector';
import { handleTranscript, type ControlTransport } from '@fleet/voice/dist/commands';
import { ManualCommand } from '@fleet/voice/dist/manual-command';
import type { JobStore } from './jobs';
import { VoiceRoom } from './voice-room';

const prepare = 'start agent scout on lab for project atlas to check tests';
const confirm = 'confirm start scout on lab';
const follow = 'tell session scout on lab to check the layout';
const phone = 'phone-one';

function fixture(hosted = false) {
  const sessions: ExternalSession[] = [];
  const starts: StartSession[] = [];
  const messages: FollowUp[] = [];
  const capabilities = { projects: ['atlas'], canStart: true, canFollowUp: true };
  const connector: SessionConnector = {
    capabilities,
    async listSessions() { return sessions; },
    async startSession(request) {
      starts.push(request);
      sessions.push({ id: 'opaque', generation: 'g1', project: request.project, name: request.name, state:'idle', canFollowUp: true });
      return { sessionId: 'opaque', requestId: 'r', idempotencyKey: request.idempotencyKey };
    },
    async inspectProgress(sessionId) {
      return { sessionId, project: 'atlas', generation: 'g1', state:'idle', canFollowUp:true, summary:'private' };
    },
    async sendFollowUp(sessionId, message) {
      messages.push(message);
      return { sessionId, requestId: 'r2', idempotencyKey: message.idempotencyKey };
    },
  };
  const room = new VoiceRoom({} as JobStore, () => {}, false, undefined, new Map([['lab',connector]]),
    undefined, undefined, undefined, hosted);
  for (const identity of [phone,'phone-two']) room['sessions'].set(identity, Date.now()+60000);
  const unavailable = async () => { throw Error('Unexpected local call'); };
  const control: ControlTransport = { status: unavailable, queue: unavailable, ...room['connectorVoiceControls']() };
  const ask = async (text: string, identity = phone) => (await handleTranscript(
    new TextEncoder().encode(JSON.stringify({type:'transcript',text})), control, undefined, identity))!;
  return { ask, room, sessions, starts, messages, capabilities, connector };
}

test('phone environment voice controls discover, prepare, confirm once, inspect and steer one generation', async () => {
  const { ask, starts, messages } = fixture();
  assert.match(await ask('list environments'), /lab/);
  assert.match(await ask('describe environment lab'), /atlas.*Starts allowed/);
  assert.match(await ask(prepare), /confirm start scout on lab/);
  assert.match(await ask(confirm,'phone-two'), /No matching/);
  assert.match(await ask('confirm start scout on office'), /No matching/);
  assert.equal(starts.length, 0);
  const [first, replay] = await Promise.all([ask(confirm),ask(confirm)]);
  assert.match(first, /Start accepted/);
  assert.match(replay, /No matching/);
  assert.deepEqual(starts, [{ name:'scout', project:'atlas', message:'check tests', idempotencyKey:starts[0].idempotencyKey }]);
  assert.match(await ask('list sessions on lab'), /scout/);
  assert.equal(await ask('check session scout on lab'), 'Session scout on lab is idle.');
  assert.match(await ask(follow), /accepted/);
  assert.deepEqual(messages, [{ message:'check the layout', expectedGeneration:'g1', idempotencyKey:messages[0].idempotencyKey }]);
  await ask(prepare);
  assert.match(await ask(confirm), /already in use/);
  assert.equal(starts.length,1);
});

test('no environment disclosure or global writes from a hosted room', async () => {
  const { ask, starts, messages } = fixture(true);
  assert.doesNotMatch(await ask('list environments'), /\blab\b/);
  assert.equal(await ask('describe environment lab'), 'Unknown environment.');
  assert.equal(await ask('list sessions on lab'), 'Unknown connector.');
  assert.match(await ask(prepare), /Cannot start/);
  assert.match(await ask(confirm), /No matching/);
  assert.equal(await ask(follow), 'Unknown connector.');
  assert.deepEqual([starts,messages],[[],[]]);
});

test('manual discovery accepts no wake word but writes require one and exact targets', () => {
  const resolve = (input: string) => new ManualCommand().resolve(input, new WakeGate(), 'Fleet');
  assert.deepEqual(resolve('list environments'), {command:'list environments'});
  for (const input of [prepare,confirm,follow]) {
    assert.ok('reply' in resolve(input));
    assert.deepEqual(resolve('Fleet, '+input), {command:input});
  }
  for (const input of [
    prepare.replace('lab','lab or office'),prepare+' for project other',confirm+' and atlas',
    'start agent scout on lab to check tests',follow+' and tell session blue on lab to update it'
  ]) assert.equal(parseCommand(input).kind, 'unknown');
});

test('disabled, out-of-scope and destructive starts are denied and stale confirmations cannot launch', async () => {
  const { ask, room, starts, connector, capabilities } = fixture();
  for (const input of [prepare.replace('atlas','unknown'),prepare.replace('check tests','drop database')])
    assert.match(await ask(input), /Cannot start/);
  await ask(prepare);
  capabilities.canStart = false;
  assert.match(await ask(confirm), /No matching/);
  capabilities.canStart = true;
  await ask(prepare);
  room['starts'].get(phone)!.expires = Date.now()-1;
  assert.match(await ask(confirm), /No matching/);
  await ask(prepare);
  connector.listSessions = async () => { room['sessions'].delete(phone); return []; };
  assert.match(await ask(confirm), /No matching/);
  assert.equal(starts.length,0);
});

test('ambiguous, stale and destructive follow-ups and lost start receipts do not trigger retries', async () => {
  const { ask, sessions, messages, starts, connector } = fixture();
  const start = connector.startSession!;
  connector.startSession = async request => { await start(request); throw Error('lost response'); };
  await ask(prepare);
  assert.match(await ask(confirm), /not confirmed/);
  assert.match(await ask(confirm), /No matching/);
  assert.equal(starts.length,1);
  assert.match(await ask(follow.replace('check the layout','force push')), /cannot be sent/);
  sessions[0].generation = 'changed';
  assert.match(await ask('check session scout on lab'), /Could not check/);
  assert.match(await ask(follow), /Session changed/);
  sessions.push({...sessions[0],id:'second'});
  assert.match(await ask(follow), /ambiguous/);
  assert.equal(messages.length,0);
});

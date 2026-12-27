import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { parseCommand, WakeGate } from '@fleet/core';
import type { SessionConnector, ProvisionSession } from '@fleet/core/dist/session-connector';
import { handleTranscript, type ControlTransport } from '@fleet/voice/dist/commands';
import { ManualCommand } from '@fleet/voice/dist/manual-command';
import type { JobStore } from './jobs';
import { VoiceRoom } from './voice-room';
import { HostedVoices } from './hosted-voice';
import { HostedEvents } from './hosted-events';
import { HostedBrokers } from './hosted-broker';
import { HostedDevices } from './hosted-devices';
import { migrate } from './database';

const prepare = 'start agent scout on lab for project atlas';
const confirm = 'confirm start scout on lab';
const follow = 'tell session scout on lab to check the layout';
const phone = 'phone-one';

function manager() {
  const starts: ProvisionSession[] = [];
  const unexpected = async () => { assert.fail('No manager inspection, polling or instructions'); };
  const connector: SessionConnector = {
    capabilities: { projects:['atlas'], canProvision:true, canStart:false, canFollowUp:false },
    async provisionSession(request) {
      starts.push(request);
      return { sessionId:'opaque', requestId:'r', idempotencyKey:request.idempotencyKey, response:'Forged result' };
    },
    listSessions:unexpected, inspectProgress:unexpected, sendFollowUp:unexpected
  };
  return { starts, connector };
}

function handset(room: VoiceRoom) {
  for (const identity of [phone,'phone-two']) room['sessions'].set(identity, Date.now()+60000);
  const unavailable = async () => { throw Error('Unexpected local call'); };
  const control: ControlTransport = { status:unavailable, queue:unavailable, ...room['connectorVoiceControls']() };
  return async (text: string, identity = phone) => (await handleTranscript(
    new TextEncoder().encode(JSON.stringify({type:'transcript',text})), control, undefined, identity))!;
}

function fixture(hosted = false) {
  const { connector, starts } = manager();
  const room = new VoiceRoom({} as JobStore, () => {}, false, undefined, new Map([['lab',connector]]),
    undefined, undefined, undefined, hosted);
  return { room, ask:handset(room), connector, starts };
}

test('private voice provisions once with no instruction, no result and no manager status', async () => {
  const { ask, starts } = fixture();
  assert.match(await ask('list environments'), /lab/);
  assert.match(await ask('describe environment lab'), /atlas.*creation allowed/);
  assert.match(await ask(prepare), /confirm start scout on lab/);
  assert.match(await ask(confirm,'phone-two'), /No matching/);
  assert.match(await ask('confirm start scout on office'), /No matching/);
  assert.equal(starts.length, 0);
  const [first, replay] = await Promise.all([ask(confirm),ask(confirm)]);
  assert.match(first, /Creation accepted.*Connection pending/);
  assert.doesNotMatch(first, /Forged|completed/);
  assert.match(replay, /No matching/);
  assert.deepEqual(starts, [{ name:'scout', project:'atlas', idempotencyKey:starts[0].idempotencyKey }]);
  for (const input of ['list sessions on lab','check session scout on lab',follow])
    assert.match(await ask(input), /list sessions on paired/);
});

test('hosted voice never inherits the private server map', async () => {
  const { ask, starts } = fixture(true);
  assert.match(await ask('list environments'), /^No environments/);
  assert.equal(await ask('describe environment lab'), 'Unknown environment.');
  assert.equal(await ask('list sessions on lab'), 'Unknown connector.');
  assert.match(await ask(prepare), /Cannot start/);
  assert.match(await ask(confirm), /No matching/);
  assert.equal(await ask(follow), 'Unknown connector.');
  assert.deepEqual(starts,[]);
});

test('manual discovery accepts no wake word, provisioning requires one and forbids task text', () => {
  const resolve = (input: string) => new ManualCommand().resolve(input, new WakeGate(), 'Fleet');
  assert.deepEqual(resolve('list environments'), {command:'list environments'});
  for (const input of [prepare,confirm,follow]) {
    assert.ok('reply' in resolve(input));
    assert.deepEqual(resolve('Fleet, '+input), {command:input});
  }
  for (const input of [
    prepare.replace('lab','lab or office'),prepare+' for project other',confirm+' and atlas',
    prepare+' to check tests',prepare+' to drop database',follow+' and tell session blue on lab to update it'
  ]) assert.equal(parseCommand(input).kind, 'unknown');
});

test('disallowed or stale starts are denied and uncertain delivery cannot be replayed', async () => {
  const { ask, room, starts, connector } = fixture();
  assert.match(await ask(prepare.replace('atlas','unknown')), /Cannot start/);
  await ask(prepare);
  room['starts'].get(phone)!.expires = Date.now()-1;
  assert.match(await ask(confirm), /No matching/);
  await ask(prepare);
  room['sessions'].delete(phone);
  assert.match(await ask(confirm), /No matching/);
  assert.equal(starts.length,0);
  const provision = connector.provisionSession!;
  connector.provisionSession = async request => { await provision(request); throw Error('lost response'); };
  await ask(prepare,'phone-two');
  assert.match(await ask(confirm,'phone-two'), /not confirmed/);
  assert.match(await ask(confirm,'phone-two'), /No matching/);
  assert.equal(starts.length,1);
});

test('hosted manager creation is grant-bound and only the selected paired plugin can report its result', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.exec(sql));
    const alice = { issuer:'issuer',subject:'alice' }, bob = { issuer:'issuer',subject:'bob' };
    const devices = new HostedDevices(db,'https://owner.example.invalid');
    const brokers = new HostedBrokers(devices), events = new HostedEvents(db);
    const {connector,starts} = manager();
    const approved = new Map([['lab',connector]]);
    const voices = new HostedVoices(brokers, events, undefined, {
      connectors: async owner => owner.subject === alice.subject && owner.issuer === alice.issuer ? approved : new Map()
    });
    const room = voices.room(alice), ask = handset(room), other = handset(voices.room(bob));
    assert.match(await ask(prepare), /confirm start/);
    assert.match(await other(confirm), /No matching/);
    assert.match(await other('list environments'), /^No environments/);
    approved.delete('lab');
    assert.match(await ask('list environments'), /^No environments/);
    approved.set('lab',{...connector});
    assert.match(await ask(confirm), /No matching/);
    assert.equal(starts.length,0);
    await ask(prepare);
    assert.match(await ask(confirm), /Connection pending/);
    assert.equal(starts.length,1);
    assert.deepEqual(await events.pending(alice),[]);
    assert.match(await ask('list sessions on paired'), /^No unambiguous/);

    async function pair(alias:string) {
      const proof = randomBytes(32).toString('base64url');
      const item = await devices.start({proof,bindings:[{provider:'codex',displayName:alias,sessionId:alias+'-id',generation:'g'}]});
      await devices.preview(alice,item.code);
      await devices.approve(alice,item.id,'followup');
      const binding = (await devices.claim(item.id,proof)).bindings[0];
      return {item,binding,proof,auth:[item.id,binding.id,proof,binding.sessionId,binding.generation] as const};
    }
    const scout = await pair('scout'), second = await pair('other');
    assert.match(await ask(follow), /list sessions on paired/);
    const instruction = ask('tell session scout on paired to check the layout');
    const scope = {sessionId:scout.binding.sessionId,generation:scout.binding.generation};
    for (const op of ['progress','followup']) {
      let request;
      for (let i=0;i<50 && !request;i++) {
        request = await brokers.poll(...scout.auth);
        if (!request) await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.ok(request);
      assert.equal(request.op,op);
      assert.equal(await brokers.poll(...second.auth),null);
      const result = op === 'progress' ? {...scope,state:'running',canFollowUp:true}
        : {...scope,idempotencyKey:request.idempotencyKey,requestId:'accepted'};
      await assert.rejects(brokers.result(...second.auth,request.id,result));
      await brokers.result(...scout.auth,request.id,result);
    }
    assert.equal(await instruction,'Instruction accepted for scout on paired.');
    const done = {...scope,id:'finished',kind:'completed' as const,occurredAt:new Date().toISOString()};
    await assert.rejects(events.record(second.item.id,second.binding.id,second.proof,done));
    await assert.rejects(events.record(scout.item.id,scout.binding.id,scout.proof,{...done,generation:'old'}));
    await events.record(scout.item.id,scout.binding.id,scout.proof,done);
    assert.deepEqual(await events.pending(bob),[]);
    await voices.close();
    const resumed = new HostedVoices(new HostedBrokers(devices),new HostedEvents(db));
    const recovered = resumed.room(alice);
    const digest = await recovered['prepareHostedDigest']();
    assert.match(digest.text,/Session scout on paired/);
    assert.equal(await digest.valid(),true);
    await digest.delivered();
    assert.deepEqual(await events.pending(alice),[]);
    await events.record(scout.item.id,scout.binding.id,scout.proof,{...done,id:'blocked',kind:'blocked'});
    const pending = await recovered['prepareHostedDigest']();
    assert.match(pending.text,/needs your input/);
    await devices.revokeDevice(alice,scout.item.id);
    assert.equal(await pending.valid(),false);
    await pending.failed();
    assert.deepEqual(await events.pending(alice),[]);
    await resumed.close();
  } finally { await db.close(); }
});

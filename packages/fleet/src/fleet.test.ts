import test from 'node:test';
import assert from 'node:assert/strict';
import { Announcements } from './index';

test('spoken results only claim changes and checks that were recorded',()=>{
  const voice=new Announcements();
  const complete={kind:'completed',task:3} as const;
  assert.equal(voice.receive({...complete,id:'saved',result:{saved:true,checkPassed:true,fixture:false}}),
    'Task 3 finished. Changes saved. The repository check passed.');
  voice.mode='digest';
  assert.equal(voice.receive({...complete,id:'empty',result:{saved:false,checkPassed:false,fixture:false}}),null);
  assert.deepEqual(voice.drain(),['Task 3 finished. No changes saved. No passing check was recorded.']);
});

test('snooze permits urgent requests once and expires at fifteen minutes', () => {
  const voice = new Announcements();
  voice.snooze(0);
  assert.equal(voice.receive({id:'a', task:1, kind:'completed'}, 899999), null);
  const approval = {id:'b', task:2, kind:'approval'} as const;
  assert.equal(voice.receive(approval, 10), 'Task 2 needs your approval.');
  assert.equal(voice.receive(approval, 20), null);
  assert.equal(voice.receive({id:'c', task:3, kind:'started'}, 900000), 'Task 3 has started.');
  assert.deepEqual(voice.drain(), ['Task 1 is finished.']);
});

test('digest keeps latest status per task and clears stale updates on blockers', () => {
  const voice = new Announcements();
  voice.mode = 'digest';
  assert.equal(voice.receive({id:'a', task:1, kind:'started'}), null);
  voice.receive({id:'b', task:2, kind:'verified'});
  voice.receive({id:'c', task:1, kind:'completed'});
  assert.equal(voice.receive({id:'d', task:2, kind:'blocked'}), 'Task 2 needs your input.');
  assert.deepEqual(voice.drain(), ['Task 1 is finished.']);
  assert.deepEqual(voice.drain(), []);
});

test('digest drains a bounded batch and retains the remainder', () => {
  const voice = new Announcements();
  voice.mode = 'digest';
  for (let task = 1; task <= 5; task++) {
    assert.equal(voice.receive({ id: `event-${task}`, task, kind: 'completed' }), null);
  }
  assert.equal(voice.pendingCount, 5);
  assert.deepEqual(voice.drain(3), ['Task 1 is finished.', 'Task 2 is finished.', 'Task 3 is finished.']);
  assert.equal(voice.pendingCount, 2);
  assert.deepEqual(voice.drain(3), ['Task 4 is finished.', 'Task 5 is finished.']);
  assert.equal(voice.pendingCount, 0);
});

test('queued is silent and running uses the started phrase for string labels', () => {
  const voice = new Announcements();
  assert.equal(voice.receive({ id: 'queued', task: 'alpha', kind: 'queued' }), null);
  assert.equal(voice.pendingCount, 0);
  assert.equal(voice.receive({ id: 'running', task: 'alpha', kind: 'running' }), 'Task alpha has started.');
});

test('snooze defers routine cancellation and failure but allows blockers once', () => {
  const voice = new Announcements();
  voice.snooze(0);
  assert.equal(voice.receive({ id: 'cancel', task: 'alpha', kind: 'cancelled' }, 1), null);
  assert.equal(voice.receive({ id: 'failure', task: 'beta', kind: 'failed' }, 2), null);
  const approval = { id: 'approval', task: 'gamma', kind: 'approval' } as const;
  const blocked = { id: 'blocked', task: 'delta', kind: 'blocked' } as const;
  assert.equal(voice.receive(approval, 3), 'Task gamma needs your approval.');
  assert.equal(voice.receive(blocked, 4), 'Task delta needs your input.');
  assert.equal(voice.receive(approval, 5), null);
  assert.equal(voice.receive(blocked, 6), null);
  assert.equal(voice.pendingCount, 2);
  const messages = voice.drain(3);
  assert.equal(messages.length, 2);
  assert.match(messages[0], /cancel/i);
  assert.equal(messages[1], 'Task beta failed. Check the task details.');
});

test('duplicate routine events do not create or replace pending messages', () => {
  const voice = new Announcements();
  voice.mode = 'digest';
  const event = { id: 'same', task: 'alpha', kind: 'completed' } as const;
  assert.equal(voice.receive(event), null);
  assert.equal(voice.receive(event), null);
  assert.equal(voice.pendingCount, 1);
  assert.deepEqual(voice.drain(3), ['Task alpha is finished.']);
  assert.equal(voice.receive(event), null);
  assert.equal(voice.pendingCount, 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WorkerListener } from './listener';

class FakeClient extends EventEmitter {
  ended = 0;
  constructor(private fail = false) { super(); }
  async connect() { if (this.fail) throw Error('offline'); }
  async query(sql: string) { assert.equal(sql, 'LISTEN fleet_jobs_changed'); }
  async end() { this.ended++; this.emit('end'); }
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('reconnects after failures, refreshes and closes every client', async () => {
  const clients: FakeClient[] = [];
  let refreshes = 0;
  const listener = new WorkerListener(() => refreshes++, () => {
    const client = new FakeClient(clients.length === 0);
    clients.push(client);
    return client;
  });
  listener.start();
  await wait(350);
  assert.equal(clients.length, 2);
  assert.equal(clients[0].ended, 1);
  assert.equal(refreshes, 1);
  clients[1].emit('notification', {channel: 'fleet_jobs_changed'});
  assert.equal(refreshes, 2);
  clients[1].emit('error', Error('lost'));
  await wait(350);
  assert.equal(clients.length, 3);
  assert.equal(clients[1].ended, 1);
  assert.equal(refreshes, 3);
  await listener.close();
  assert.equal(clients[2].ended, 1);
  await wait(300);
  assert.equal(clients.length, 3);
});

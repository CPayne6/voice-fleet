import test from 'node:test';
import assert from 'node:assert/strict';
import { supervise } from './supervisor';
import type { JobStore } from './jobs';

test('a service upgrade drains an active job without claiming another', {timeout:15000}, async () => {
  let claims=0;
  let started!:()=>void;
  const claimed=new Promise<void>(resolve=>{started=resolve;});
  const outcomes:string[]=[];
  const store={
    async failExpired(){return 0;},
    async claim(){claims++; started(); return {id:'job',leaseId:'lease',goal:'test'};},
    async instructions(){return [];},
    async finish(_id:string,_lease:string,outcome:string){outcomes.push(outcome);return true;}
  } as unknown as JobStore;
  const stop=supervise(store,'fixture',()=>{});
  await claimed;
  await stop(true);
  assert.equal(claims,1);
  assert.deepEqual(outcomes,['completed']);
});

test('lease expiry runs at startup and shutdown waits for in-flight cleanup', async () => {
  let finish!: (count: number) => void;
  let calls = 0;
  let notifications = 0;
  const store = { failExpired() { calls++; return new Promise<number>(resolve => { finish = resolve; }); } } as unknown as JobStore;
  const stop = supervise(store, 'disabled', () => notifications++);
  assert.equal(calls, 1);
  let stopped = false;
  const ending = stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  finish(1);
  await ending;
  assert.equal(notifications, 1);
  assert.equal(stopped, true);
});

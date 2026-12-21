import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { JobStore } from './jobs';

test('task numbers survive migration, retries and state transitions', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.exec(sql));
    await db.exec('ALTER TABLE operations.jobs DROP COLUMN task_number; DELETE FROM operations.migrations WHERE version = 5');
    await db.exec("INSERT INTO operations.jobs(request_id, goal) VALUES ('old1','old'), ('old2','old')");
    await migrate(sql => db.exec(sql));
    const store = new JobStore(db);
    const old = await store.list();
    assert.equal(new Set(old.map(job => job.taskNumber)).size, 2);
    assert.ok(old.every(job => Number.isSafeInteger(job.taskNumber) && job.taskNumber > 0));
    const created = await Promise.all(Array.from({length: 10}, (_, i) => store.create(`new-${i}`, 'test')));
    assert.equal(new Set([...old, ...created].map(job => job.taskNumber)).size, 12);
    assert.equal((await store.create('new-0', 'test')).taskNumber, created[0].taskNumber);
    const claim = await store.claim(60, 'fixture');
    assert.equal(claim?.taskNumber, old.find(job => job.id === claim?.id)?.taskNumber);
    const cancelled = await store.cancel(created[0].id);
    assert.equal(cancelled.taskNumber, created[0].taskNumber);
    await migrate(sql => db.exec(sql));
    assert.equal((await store.create('new-0', 'test')).taskNumber, created[0].taskNumber);
  } finally { await db.close(); }
});

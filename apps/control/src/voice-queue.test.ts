import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { JobStore } from './jobs';
import { queueAcknowledgement } from './voice-room';

test('voice queue acknowledgment reflects current worker heartbeat', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.query(sql));
    const store = new JobStore(db);
    const job = await store.create('voice-request', 'Review the page');
    assert.equal((await store.create('voice-request', 'Review the page')).id, job.id);
    assert.equal((await store.list()).length, 1);
    assert.equal(await queueAcknowledgement(job, false, () => store.runners()), `Task ${job.taskNumber} queued. No runner is reporting in yet.`);
    await db.query("INSERT INTO operations.runners(id, provider, slots, seen_at) VALUES (gen_random_uuid(), 'fixture', 1, now() - interval '31 seconds')");
    assert.match(await queueAcknowledgement(job, false, () => store.runners()), /No runner is reporting/);
    await db.query("UPDATE operations.runners SET seen_at = now()");
    assert.equal(await queueAcknowledgement(job, false, () => store.runners()), `Task ${job.taskNumber} queued.`);
    assert.equal(await queueAcknowledgement(job, true, async () => { throw Error('should not query'); }), `Task ${job.taskNumber} queued.`);
    assert.match(await queueAcknowledgement(job, false, async () => { throw Error('unavailable'); }), /No runner is reporting/);
    assert.equal((await store.list())[0].status, 'queued');
  } finally { await db.close(); }
});

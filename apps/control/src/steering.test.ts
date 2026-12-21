import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { JobStore } from './jobs';

test('instructions persist idempotently and guard completion', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.query(sql));
    const jobs = new JobStore(db);
    const job = await jobs.create('steer-job', 'Example');
    await jobs.steer(job.id, 'one', 'First');
    await jobs.steer(job.id, 'one', 'First');
    await assert.rejects(jobs.steer(job.id, 'one', 'Different'));
    const lease = (await jobs.claim(60, 'fixture'))!;
    const first = await jobs.instructions(job.id, '0');
    assert.deepEqual(first.map(x => x.message), ['First']);
    await jobs.steer(job.id, 'two', 'Second');
    assert.equal(await jobs.finish(job.id, lease.leaseId, 'completed', 'done', undefined, first[0].sequence), false);
    assert.equal(await jobs.finish(job.id, lease.leaseId, 'failed', 'Repository check failed.', undefined, first[0].sequence), false);
    const next = await jobs.instructions(job.id, first[0].sequence);
    assert.deepEqual(next.map(x => x.message), ['Second']);
    assert.equal(await jobs.finish(job.id, lease.leaseId, 'completed', 'done', undefined, next[0].sequence), true);
    await assert.rejects(jobs.steer(job.id, 'three', 'Late'));
  } finally { await db.close(); }
});

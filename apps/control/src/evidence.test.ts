import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { JobStore, type WorkerEvidence } from './jobs';

test('worker evidence is atomic with completion and legacy events remain readable', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.query(sql));
    const jobs = new JobStore(db);
    const first = await jobs.create('evidence', 'Example');
    const lease = (await jobs.claim(60, 'fixture'))!;
    const evidence: WorkerEvidence = { provider: 'fixture', elapsedMs: 12, checks: ['file check'], changes: 'none', outcome: 'completed' };
    assert.equal(await jobs.finish(first.id, crypto.randomUUID(), 'completed', 'stale', evidence), false);
    assert.equal((await jobs.history(first.id)).length, 2);
    assert.equal(await jobs.finish(first.id, lease.leaseId, 'completed', 'done', evidence), true);
    const history = await jobs.history(first.id);
    assert.equal(history[0].evidence, undefined);
    assert.equal(history[2].detail, 'done');
    assert.deepEqual(history[2].evidence, evidence);
    await jobs.recordPublication(first.id,'https://github.com/org/site/pull/12');
    const published = await jobs.history(first.id);
    assert.equal(published[3].kind,'draft_opened');
    assert.deepEqual(published[2].evidence,evidence);
    const legacy = await jobs.create('legacy', 'Legacy');
    const legacyLease = (await jobs.claim(60, 'fixture'))!;
    assert.equal(await jobs.finish(legacy.id, legacyLease.leaseId, 'failed', 'failed'), true);
    assert.equal((await jobs.history(legacy.id))[2].evidence, undefined);
    await jobs.recordPublication(legacy.id);
    assert.equal((await jobs.history(legacy.id)).length,3);
  } finally { await db.close(); }
});

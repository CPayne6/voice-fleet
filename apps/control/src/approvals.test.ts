import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { JobStore } from './jobs';
import { ApprovalStore } from './approvals';

test('approval transitions, expiry, and events', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.query(sql));
    const jobs = new JobStore(db);
    const approvals = new ApprovalStore(db);
    const job = await jobs.create('approval-test', 'Sample');
    const request = await approvals.request(job.id, 'review', 60);
    assert.equal((await approvals.pending()).length, 1);
    await assert.rejects(approvals.request(job.id, 'again', 60));
    assert.equal((await approvals.decide(request.id, 'approved')).decision, 'approved');
    await assert.rejects(approvals.decide(request.id, 'denied'));
    assert.equal((await jobs.list())[0].status, 'queued');
    const expiry = await approvals.request(job.id, 'expiry', 60);
    await db.query("UPDATE operations.approvals SET expires_at = now() - interval '1 second' WHERE id = $1", [expiry.id]);
    assert.equal(await approvals.failExpired(), 1);
    assert.equal(await approvals.failExpired(), 0);
    assert.equal((await jobs.list())[0].status, 'cancelled');
    assert.deepEqual((await jobs.history(job.id)).map(e => e.kind), ['queued', 'approval', 'approved', 'approval', 'approval_expired']);
  } finally { await db.close(); }
});

test('sample denial and expired decisions cannot be replayed', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.query(sql));
    const approvals = new ApprovalStore(db);
    const jobs = new JobStore(db);
    const sample = await approvals.sample();
    assert.equal(sample.operation, 'Run an isolated temporary file check');
    assert.equal((await jobs.list())[0].goal, 'Sample: run a temporary file check');
    assert.equal((await approvals.decide(sample.id, 'denied')).decision, 'denied');
    await assert.rejects(approvals.decide(sample.id, 'approved'));
    assert.equal((await jobs.list())[0].status, 'cancelled');
    assert.deepEqual((await jobs.history(sample.jobId)).map(e => e.kind), ['approval', 'denied']);
    const expired = await approvals.sample();
    await db.query("UPDATE operations.approvals SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.id]);
    await assert.rejects(approvals.decide(expired.id, 'approved'));
    assert.equal(await approvals.failExpired(), 1);
    await assert.rejects(approvals.decide(expired.id, 'denied'));
    assert.equal(await approvals.failExpired(), 0);
  } finally { await db.close(); }
});

import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { migrate } from './database';
import { JobStore, type Job } from './jobs';
import { createApp } from './main';

test('jobs API reports the actual claimant and keeps unassigned and historical jobs unknown', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const upgrade = () => migrate(sql => db.exec(sql));
  await upgrade();
  await db.exec(`
    ALTER TABLE operations.jobs DROP COLUMN agent_provider;
    DELETE FROM operations.migrations WHERE version = 7;
    INSERT INTO operations.jobs(request_id, goal, status) VALUES ('historic', 'historic', 'completed');
    INSERT INTO operations.runners(id, provider, slots) VALUES (gen_random_uuid(), 'fixture', 2);
  `);
  await upgrade();
  const jobs = new JobStore(db);
  const a = await jobs.create('a', 'first', 'atlas');
  await assert.rejects(db.exec("UPDATE operations.jobs SET agent_provider='unknown'"), { code: '23514' });
  const first = (await jobs.claim(60, 'codex'))!;
  assert.equal(first.id, a.id);
  assert.equal(first.agentProvider, 'codex');
  await jobs.create('b', 'second', 'website');
  const second = (await jobs.claim(60, 'claude'))!;
  await jobs.create('c', 'pending');
  assert.ok(await jobs.finish(first.id, first.leaseId, 'completed', 'done'));
  await upgrade();
  assert.equal((await jobs.create('a', 'first', 'atlas')).agentProvider, 'codex');
  const { app, io } = await createApp(jobs, async token => {
    if (token !== 'test') throw Error();
    return 'owner';
  });
  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch(await app.getUrl() + '/api/jobs', { headers: { 'cf-access-jwt-assertion': 'test' } });
    assert.equal(response.status, 200);
    const list: Job[] = await response.json();
    assert.deepEqual(Object.fromEntries(list.map(j => [j.goal, [j.status, j.project, j.agentProvider]])), {
      historic: ['completed', null, null],
      first: ['completed', 'atlas', 'codex'],
      second: ['running', 'website', 'claude'],
      pending: ['queued', null, null],
    });
    assert.equal(second.id, list.find(j => j.goal === 'second')?.id);
  } finally {
    await io.close();
    await app.close();
  }
});

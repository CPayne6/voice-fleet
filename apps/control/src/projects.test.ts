import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { JobStore } from './jobs';

test('project round trip and idempotency', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.query(sql));
    const jobs = new JobStore(db);
    const item = await jobs.create('project-test', 'Check', 'Website');
    assert.equal(item.project, 'Website');
    assert.equal((await jobs.create('project-test', 'Check', 'Website')).id, item.id);
    await assert.rejects(jobs.create('project-test', 'Check', 'Other'));
    await assert.rejects(jobs.create('project-test', 'Check'));
    assert.equal((await jobs.list())[0].project, 'Website');
    assert.equal((await jobs.claim(60, 'codex'))?.project, 'Website');
    const plain = await jobs.create('no-project', 'Plain');
    assert.equal(plain.project, null);
    assert.equal((await jobs.cancel(plain.id)).project, null);
  } finally { await db.close(); }
});

import { projectSummary, spokenProjects } from './projects';

test('spoken projects are bounded, unique allowlisted aliases and never paths', () => {
  assert.equal(projectSummary(''), 'No named projects configured. Use the default project.');
  const list = 'atlas,atlas,../secret,UPPER,bravo,charlie,delta,echo,foxtrot';
  assert.deepEqual(spokenProjects(list), ['atlas','bravo','charlie','delta','echo','foxtrot']);
  assert.equal(projectSummary(list), 'Named projects: atlas, bravo, charlie, delta, echo. More projects are configured. You can also select the default project.');
});

import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { migrate } from './database';
import { JobStore } from './jobs';
import { ApprovalStore } from './approvals';
import { runNext } from './supervisor';
import { parseResult } from './runner';

test('two active worker slots keep instructions and results separate', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await migrate(sql => db.exec(sql));
  const store = new JobStore(db);
  const first = await store.create('parallel-a','first');
  const second = await store.create('parallel-b','second');
  const abort = new AbortController();
  const both = Promise.all([1,2].map(()=>runNext(store,'fixture',()=>{},abort.signal)));
  try {
    for (let i=0;i<50 && (await store.list()).some(j=>j.status!=='running');i++)
      await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal((await store.list()).filter(j=>j.status==='running').length,2);
    assert.ok((await store.list()).every(job => job.agentProvider === 'fixture'));
    await store.steer(second.id,'extra','follow up only on second');
    await both;
    assert.equal((await store.history(first.id)).at(-1)?.detail,'Fixture passed');
    assert.equal((await store.history(second.id)).at(-1)?.detail,'Follow-up verified in same workspace');
  } finally { abort.abort(); await both; }
});

test('a stalled worker loses its lease and cannot replace failure with a late success', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await migrate(sql => db.exec(sql));
  const store = new JobStore(db);
  const job = await store.create('stale','test failure');
  const lease = await store.claim(60, 'fixture');
  assert.ok(lease);
  assert.equal(await store.claim(60, 'fixture'), null);
  await db.exec("UPDATE operations.jobs SET lease_expires_at=now()-interval '1 second'");
  assert.equal(await store.failExpired(),1);
  assert.equal(await store.finish(job.id,lease.leaseId,'completed','late'),false);
  assert.equal(await store.claim(60, 'fixture'), null);
  assert.deepEqual((await store.history(job.id)).map(e=>e.kind),['queued','running','failed']);
  const failed = await store.create('error','simulate a worker error');
  await runNext(store,'fixture',()=>{},new AbortController().signal,async()=>{ throw Error('private detail'); });
  assert.equal((await store.history(failed.id)).at(-1)?.detail,'Worker execution failed');
});

test('provider adapters require successful terminal events', () => {
  const message = JSON.stringify({type:'item.completed', item:{type:'agent_message',text:'done'}});
  assert.throws(()=>parseResult('codex',message));
  assert.equal(parseResult('codex',message+'\n{"type":"turn.completed"}'),'done');
  assert.equal(parseResult('claude','{"type":"result","subtype":"success","result":"passed"}'),'passed');
  assert.throws(()=>parseResult('claude','{"type":"result","is_error":true}'));
});

test('migrations preserve jobs, ordered history and relational constraints on restart', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const run = (sql: string) => db.exec(sql);
  await migrate(run);
  const {rows: [job]} = await db.query<{id:string; status:string}>(
    "INSERT INTO operations.jobs(request_id,goal) VALUES ('first','check navigation') RETURNING id,status"
  );
  assert.equal(job.status, 'queued');
  await db.query("INSERT INTO operations.events(job_id,kind) VALUES ($1,'queued'),($1,'started')", [job.id]);
  await migrate(run);
  const history = await db.query<{kind:string}>(
    'SELECT kind FROM operations.events WHERE job_id=$1 ORDER BY sequence', [job.id]
  );
  assert.deepEqual(history.rows.map(row => row.kind), ['queued','started']);
  await assert.rejects(run("INSERT INTO operations.jobs(request_id,goal) VALUES ('first','duplicate')"), {code:'23505'});
  await assert.rejects(run("INSERT INTO operations.events(job_id,kind) VALUES (gen_random_uuid(),'orphan')"), {code:'23503'});
});

test('destructive job creation atomically requires approval and follow-ups are blocked', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await migrate(sql => db.exec(sql));
  const store = new JobStore(db);
  for (const [i, goal] of ['force-push main', 'delete the repository', 'drop database production'].entries()) {
    const job = await store.create(`risk-${i}`, goal);
    assert.equal(job.status, 'waiting');
    assert.equal((await store.create(`risk-${i}`, goal)).id, job.id);
    const approvals = await db.query<{operation:string}>("SELECT operation FROM operations.approvals WHERE job_id=$1 AND decision IS NULL AND expires_at > now()", [job.id]);
    assert.equal(approvals.rows.length, 1);
    assert.ok(approvals.rows[0].operation);
    assert.deepEqual((await store.history(job.id)).map(e => e.kind), ['approval']);
  }
  assert.equal(await store.claim(60, 'fixture'), null);
  const ordinary = await store.create('normal', 'Check status');
  await assert.rejects(store.steer(ordinary.id, 'danger', 'force-push main'));
  assert.deepEqual(await store.instructions(ordinary.id, '0'), []);
});

test('named sessions retain stable identities, parent links, approval and steering history', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await migrate(sql => db.exec(sql));
  const store = new JobStore(db);
  const first = await store.createSession('initial', 'first-turn', 'Check navigation', 'dashboard');
  const [saved] = await store.listSessions();
  assert.deepEqual(saved, {
    id: saved.id, sessionNumber: first.sessionNumber, name: 'first-turn', project: 'dashboard',
    parentSessionId: null, taskNumber: first.taskNumber, status: 'queued',
  });
  assert.deepEqual(await store.createSession('initial', 'first-turn', 'Check navigation', 'dashboard'), first);
  assert.equal((await store.list())[0].sessionName, 'first-turn');
  await assert.rejects(store.create('initial', first.goal, 'dashboard'), /Conflicting request ID/);
  await assert.rejects(store.createSession('other', 'first-turn', 'Other project', 'second'), /already in use/);
  await assert.rejects(store.createSession('invalid', 'upper-case\n', 'Invalid'), /lowercase session name/);
  await assert.rejects(store.createSession('missing', 'missing', 'Invalid parent', 'dashboard',
    '00000000-0000-0000-0000-000000000001'), /Parent session not found/);

  await assert.rejects(db.query(`INSERT INTO operations.jobs(request_id, goal, session_id, status)
    VALUES ('second-turn', 'Concurrent turn', $1, 'waiting')`, [saved.id]), { constraint: 'jobs_one_active_session_turn' });
  const lease = await store.claim(60, 'codex');
  assert.equal(lease?.sessionNumber, first.sessionNumber);
  assert.equal(lease?.sessionName, first.sessionName);
  assert.ok(lease);
  await store.steer(first.id, 'follow-up', 'Check the same workspace');
  assert.equal(await store.finish(first.id, lease.leaseId, 'completed', 'Done', undefined, '1'), true);

  const child = await store.createSession('child', 'verify-reset', 'drop database staging', 'dashboard', saved.id);
  assert.equal(child.status, 'waiting');
  assert.notEqual(child.sessionNumber, first.sessionNumber);
  assert.equal((await store.createSession('child', 'verify-reset', child.goal, 'dashboard', saved.id)).id, child.id);
  await assert.rejects(store.createSession('child', 'verify-reset', child.goal, 'dashboard'), /Conflicting request ID/);
  assert.equal(await store.claim(60, 'codex'), null);
  const approvals = new ApprovalStore(db);
  const [pending] = await approvals.pending();
  await approvals.decide(pending.id, 'denied');
  await migrate(sql => db.exec(sql));
  const sessions = await new JobStore(db).listSessions();
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].parentSessionId, saved.id);
  assert.equal(sessions[0].status, 'cancelled');
  assert.deepEqual(sessions[1], { ...saved, status: 'completed' });
  assert.deepEqual((await store.history(first.id)).map(event => event.kind), ['queued', 'running', 'instruction', 'completed']);
});

test('migration preserves existing running jobs and blocks claim until the count drops below ten', async t => {
  const db = new PGlite(); t.after(() => db.close());
  // Run the previous migrations, then simulate a populated database upgrading.
  await migrate(async sql => {
    if (!sql.includes('CREATE TABLE operations.sessions')) await db.exec(sql);
  });
  await db.exec(`INSERT INTO operations.jobs(request_id, goal, status, lease_id, lease_expires_at)
    SELECT 'legacy-' || n, 'Existing work', 'running', gen_random_uuid(), now() - interval '1 second'
    FROM generate_series(1, 11) AS n`);
  await migrate(sql => db.exec(sql));
  const store = new JobStore(db);
  const queued = await store.createSession('queue', 'saved', 'Queue first turn');
  await store.createSession('gated', 'gated', 'drop database staging');
  assert.equal(await store.claim(60, 'fixture'), null);
  assert.equal((await store.list()).filter(job => job.status === 'running').length, 11);
  assert.equal(await store.failExpired(), 11);
  assert.equal((await store.claim(60, 'fixture'))?.id, queued.id);
});

import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { migrate } from './database';
import { JobStore } from './jobs';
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

'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('../../apps/control/node_modules/pg');
const { migrate } = require('../../apps/control/dist/database');
const { JobStore } = require('../../apps/control/dist/jobs');

async function waitForBlocked(pool, pid) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows: [row] } = await pool.query('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid]);
    if (row.blocked) return;
    await delay(20);
  }
  throw Error('Competing claim never waited on the running quota');
}

async function checkRunningQuota(pool, store) {
  for (let i = 0; i < 9; i++) await store.create('legacy-' + i, 'Legacy queue entry');
  const running = await Promise.all(Array.from({ length: 9 }, () => store.claim(60, 'fixture')));
  assert.ok(running.every(Boolean));
  assert.equal(new Set(running.map(job => job.id)).size, 9);
  const tenth = await store.createSession('named', 'named', 'Named first turn');
  const eleventh = await store.create('queued-for-slot', 'Legacy overflow waits');
  const approval = await store.createSession('waiting', 'waiting', 'drop database staging');
  assert.equal(approval.status, 'waiting');

  const owner = await pool.connect();
  const contender = await pool.connect();
  let pending;
  try {
    await owner.query('BEGIN');
    const held = await new JobStore(owner).claim(60, 'codex');
    assert.equal(held?.sessionNumber, tenth.sessionNumber);
    const { rows: [row] } = await contender.query('SELECT pg_backend_pid() AS pid');
    pending = new JobStore(contender).claim(60, 'claude');
    pending.catch(() => {}); // Observe an early rejection until the lock probe completes.
    await waitForBlocked(pool, row.pid);
    await owner.query('COMMIT');
    assert.equal(await pending, null);
  } finally {
    await owner.query('ROLLBACK');
    try { await pending; } finally { owner.release(); contender.release(); }
  }

  const jobs = await store.list();
  assert.equal(jobs.filter(job => job.status === 'running').length, 10);
  assert.equal(jobs.find(job => job.id === eleventh.id).status, 'queued');
  assert.deepEqual((await store.history(eleventh.id)).map(event => event.kind), ['queued']);
  assert.equal(await store.claim(60, 'codex'), null);
  assert.equal(await store.finish(running[0].id, running[0].leaseId, 'completed', 'Finished'), true);
  assert.equal((await store.claim(60, 'claude'))?.id, eleventh.id);
}

async function checkSavedQuota(pool, store) {
  const [first, retry] = await Promise.all([
    store.createSession('same-request', 'retry-name', 'Check retry'),
    store.createSession('same-request', 'retry-name', 'Check retry'),
  ]);
  assert.equal(first.id, retry.id);
  assert.equal(first.sessionNumber, retry.sessionNumber);
  assert.equal((await store.history(first.id)).length, 1);

  await pool.query(`INSERT INTO operations.sessions(name)
    SELECT 'seed-' || n FROM generate_series(1, 996) AS n`);
  const contenders = await Promise.allSettled([
    store.createSession('last-a', 'last-a', 'Save last slot'),
    store.createSession('last-b', 'last-b', 'Save last slot'),
  ]);
  assert.equal(contenders.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.match(contenders.find(outcome => outcome.status === 'rejected').reason.message, /Saved session limit reached/);
  const { rows: [count] } = await pool.query('SELECT count(*)::int AS count FROM operations.sessions');
  assert.equal(count.count, 1000);
  assert.equal((await store.createSession('same-request', 'retry-name', 'Check retry')).id, first.id);
  const { rows: [writes] } = await pool.query("SELECT count(*)::int AS count FROM operations.jobs WHERE goal = 'Save last slot'");
  assert.equal(writes.count, 1);
}

async function main() {
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, 'fleet_ci');
  const database = 'fleet_sessions_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ max: 1 });
  let pool;
  try {
    await admin.query('CREATE DATABASE ' + database);
    pool = new Pool({ database, max: 12, statement_timeout: 10000 });
    const migrationClient = await pool.connect();
    try { await migrate(sql => migrationClient.query(sql)); } finally { migrationClient.release(); }
    const store = new JobStore(pool);
    await checkRunningQuota(pool, store);
    await checkSavedQuota(pool, store);
    console.log('PASS: PostgreSQL session idempotency and atomic running and saved quotas');
  } finally {
    try {
      if (pool) {
        await pool.end();
        await admin.query('DROP DATABASE ' + database);
      }
    } finally { await admin.end(); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

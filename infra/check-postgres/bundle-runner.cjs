'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { parseEnv } = require('node:util');

let stage = 'validate disposable rehearsal settings';

async function waitFor(check, limit = 20000) {
  const deadline = Date.now() + limit;
  do {
    const result = await check();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw Error('Rehearsal timed out');
}

async function main() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.match(process.env.COMPOSE_PROJECT_NAME, /^fleet-rehearsal-\d+-\d+$/);
  const bundle = path.join(fs.realpathSync(process.env.RUNNER_TEMP), 'fleet-rehearsal');
  assert.equal(fs.realpathSync(process.cwd()), bundle);
  const env = parseEnv(fs.readFileSync('runner.env', 'utf8'));
  assert.equal(env.FLEET_WORKER_MODE, 'fixture');
  assert.equal(env.FLEET_CONCURRENCY, '2');
  assert.equal(env.PGHOST, '127.0.0.1');
  assert.equal(env.PGPORT, '55432');
  assert.equal(env.PGDATABASE, 'fleet_prod');
  assert.equal(env.PGUSER, 'postgres');
  assert.ok(env.PGPASSWORD);

  stage = 'load packaged database client and JobStore';
  const mainFile = path.join(bundle, 'active-runner', 'dist', 'worker-main.js');
  const fromRunner = createRequire(mainFile);
  const { Pool } = fromRunner('pg');
  const { JobStore } = fromRunner('./jobs.js');
  const pool = new Pool({
    host: env.PGHOST, port: Number(env.PGPORT), database: env.PGDATABASE,
    user: env.PGUSER, password: env.PGPASSWORD,
    connectionTimeoutMillis: 3000, query_timeout: 3000,
  });
  const store = new JobStore(pool);
  let worker;
  let stopped;
  let exited;
  async function stopWorker() {
    if (!exited) worker.kill('SIGTERM');
    const timeout = setTimeout(() => worker.kill('SIGKILL'), 10000);
    try { return await stopped; } finally { clearTimeout(timeout); }
  }

  try {
    stage = 'launch the packaged fixture runner and observe two slots';
    assert.deepEqual(await store.runners(), []);
    worker = spawn(process.execPath, [mainFile], { cwd: bundle, env, stdio: 'ignore' });
    stopped = new Promise(resolve => {
      worker.once('error', () => { exited = { code: null }; resolve(exited); });
      worker.once('exit', code => { exited = { code }; resolve(exited); });
    });
    const heartbeat = async () => {
      assert.equal(exited, undefined);
      const { rows } = await pool.query('SELECT id, seen_at FROM operations.runners');
      if (!rows.length) return;
      assert.equal(rows.length, 1);
      assert.deepEqual(await store.runners(), [{ provider: 'fixture', slots: 2 }]);
      return rows[0];
    };
    const first = await waitFor(heartbeat);
    console.log('PASS: Packaged fixture runner registered two slots in PostgreSQL');

    stage = 'claim two jobs concurrently and record a follow-up';
    const firstJob = await store.create(randomUUID(), 'Verify the packaged fixture workspace');
    const secondJob = await store.create(randomUUID(), 'Verify the second packaged fixture slot');
    await waitFor(async () => {
      assert.equal(exited, undefined);
      const jobs = await store.list();
      const statuses = [firstJob.id, secondJob.id].map(id => jobs.find(job => job.id === id)?.status);
      assert.ok(statuses.every(status => status === 'queued' || status === 'running'));
      return statuses.every(status => status === 'running');
    });
    await store.steer(firstJob.id, randomUUID(), 'Check the same workspace');

    stage = 'verify fixture completion and follow-up evidence';
    const checkCompletion = async job => {
      const events = await store.history(job.id);
      const completion = events.at(-1);
      assert.notEqual(completion.kind, 'failed');
      return completion.kind === 'completed' ? events : undefined;
    };
    const [history, secondHistory] = await waitFor(async () => {
      assert.equal(exited, undefined);
      const firstEvents = await checkCompletion(firstJob);
      const secondEvents = await checkCompletion(secondJob);
      return firstEvents && secondEvents ? [firstEvents, secondEvents] : undefined;
    });
    assert.deepEqual(history.map(event => event.kind), ['queued', 'running', 'instruction', 'completed']);
    assert.deepEqual(secondHistory.map(event => event.kind), ['queued', 'running', 'completed']);
    const { detail, evidence } = history.at(-1);
    assert.equal(detail, 'Follow-up verified in same workspace');
    assert.equal(evidence.provider, 'fixture');
    assert.equal(evidence.changes, 'none');
    assert.equal(evidence.outcome, 'completed');
    assert.deepEqual(evidence.checks, ['Temporary file write and readback', 'Same workspace follow-up']);
    assert.equal(secondHistory.at(-1).evidence.provider, 'fixture');
    console.log('PASS: Both fixture jobs completed and the follow-up verified the same workspace');

    stage = 'verify that the same runner refreshes its PostgreSQL heartbeat';
    await waitFor(async () => {
      const current = await heartbeat();
      assert.equal(current?.id, first.id);
      return current.seen_at > first.seen_at;
    });
    console.log('PASS: Packaged runner refreshed its PostgreSQL heartbeat');

    stage = 'stop the runner and verify heartbeat removal';
    assert.equal((await stopWorker()).code, 0);
    assert.deepEqual(await store.runners(), []);
    assert.equal((await pool.query('SELECT id FROM operations.runners WHERE id = $1', [first.id])).rowCount, 0);
    console.log('PASS: Packaged runner stopped and removed its heartbeat');
  } finally {
    try {
      if (worker && !exited) await stopWorker();
    } finally {
      await pool.end();
    }
  }
}

main().catch(() => {
  console.error('FAIL: ' + stage);
  process.exitCode = 1;
});

'use strict';
// CI only: the service container and both databases are disposable.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { Pool } = require('../../apps/control/node_modules/pg');

async function main() {
  const container = process.env.CI_POSTGRES_CONTAINER;
  if (!process.env.CI || !/^[a-f0-9]{12,64}$/.test(container || '') || process.env.PGDATABASE !== 'fleet_ci' || process.env.PGHOST !== '127.0.0.1') throw Error('Requires the disposable CI PostgreSQL service');
  const docker = (...args) => execFileSync('docker', ['exec', '-u', 'postgres', container, ...args], { stdio: 'inherit' });
  const source = new Pool();
  let restored;
  try {
    const sourceJobs = await source.query('SELECT * FROM operations.jobs ORDER BY task_number, id');
    const sourceEvents = await source.query('SELECT * FROM operations.events ORDER BY sequence');
    assert.ok(sourceJobs.rowCount > 0 && sourceEvents.rowCount > 0, 'source history must not be empty');
    docker('pg_dump', '-U', 'postgres', '-Fc', '-f', '/tmp/fleet-ci.dump', 'fleet_ci');
    docker('createdb', '-U', 'postgres', 'fleet_restore_ci');
    docker('pg_restore', '-U', 'postgres', '--exit-on-error', '-d', 'fleet_restore_ci', '/tmp/fleet-ci.dump');
    restored = new Pool({ database: 'fleet_restore_ci' });
    const jobs = await restored.query('SELECT * FROM operations.jobs ORDER BY task_number, id');
    const events = await restored.query('SELECT * FROM operations.events ORDER BY sequence');
    assert.equal(jobs.rowCount, sourceJobs.rowCount);
    assert.equal(events.rowCount, sourceEvents.rowCount);
    assert.deepEqual(jobs.rows, sourceJobs.rows);
    assert.deepEqual(events.rows, sourceEvents.rows);
    console.log('PASS: disposable PostgreSQL backup and restored ordered job history');
  } finally {
    if (restored) await restored.end();
    await source.end();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });

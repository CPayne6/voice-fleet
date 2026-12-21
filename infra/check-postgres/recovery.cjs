'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync, readFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { resolve, join } = require('node:path');
const net = require('node:net');
const { Client } = require('../../apps/control/node_modules/pg');
const { migrate } = require('../../apps/control/dist/database');
const { JobStore } = require('../../apps/control/dist/jobs');

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolvePort(port));
    });
  });
}
async function run() {
  const bin = resolve(process.env.FLEET_TEST_PG_BIN || 'artifacts/pg-check/bin');
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const dir = mkdtempSync(join(resolve('artifacts/pg-check'), 'recovery-'));
  const data = join(dir, 'data');
  const port = await freePort();
  const env = { ...process.env, PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'postgres', PGPASSWORD: randomBytes(32).toString('hex'), PGDATABASE: 'postgres' };
  const command = (name, args, extra = {}) => execFileSync(join(bin, name + suffix), args, { env, windowsHide: true, timeout: 60000, ...extra });
  const ctl = (...args) => command('pg_ctl', ['-D', data, '-w', ...args], { stdio: 'inherit' });
  let started = false;
  try {
    const passwordFile = join(dir, 'password');
    writeFileSync(passwordFile, env.PGPASSWORD + '\n', { flag: 'wx', mode: 0o600 });
    command('initdb', ['-D', data, '--no-locale', '-E', 'UTF8', '-U', 'postgres', '-A', 'scram-sha-256', '--pwfile=' + passwordFile, ...(process.env.FLEET_TEST_PG_SHARE ? ['-L', process.env.FLEET_TEST_PG_SHARE] : [])]);
    rmSync(passwordFile);
    try { ctl('-l', join(dir, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`, 'start'); } catch (error) { try { console.error(readFileSync(join(dir, 'postgres.log'), 'utf8')); } catch {} throw error; }
    started = true;
    const connection = database => new Client({host: env.PGHOST, port, user: env.PGUSER, password: env.PGPASSWORD, database});
    const admin = connection('postgres'); await admin.connect();
    try { await admin.query('CREATE DATABASE fleet_recovery_source'); await admin.query('CREATE DATABASE fleet_recovery_target'); }
    finally { await admin.end(); }
    const source = connection('fleet_recovery_source'); await source.connect();
    let expected, history;
    try {
      await migrate(sql => source.query(sql));
      const jobs = new JobStore(source);
      expected = await jobs.create('recovery-proof', 'Recovery test');
      await jobs.cancel(expected.id);
      history = await jobs.history(expected.id);
    } finally { await source.end(); }
    const dump = join(dir, 'recovery.dump');
    command('pg_dump', ['-Fc', '-f', dump, '-d', 'fleet_recovery_source']);
    command('pg_restore', ['--list', dump]);
    command('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '-d', 'fleet_recovery_target', dump]);
    const target = connection('fleet_recovery_target'); await target.connect();
    try {
      const jobs = new JobStore(target);
      const verify = async () => {
        const restored = (await jobs.list()).find(item => item.id === expected.id);
        assert.ok(restored);
        assert.equal(restored.taskNumber, expected.taskNumber);
        assert.equal(restored.goal, expected.goal);
        assert.equal(restored.status, 'cancelled');
        assert.deepEqual(await jobs.history(expected.id), history);
      };
      await verify();
      await migrate(sql => target.query(sql));
      await verify();
    } finally { await target.end(); }
    console.log('Disposable PostgreSQL backup, restore, ORM reads and migration replay passed');
  } finally {
    try { if (started) ctl('-m', 'fast', 'stop'); }
    finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });






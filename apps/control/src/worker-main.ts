import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { migrate } from './database';
import { JobStore } from './jobs';
import { supervise, workerMode } from './supervisor';

async function main() {
  if (!process.env.PGHOST) throw Error('PGHOST is required for the worker');
  const mode = workerMode();
  if (mode === 'disabled') throw Error('FLEET_WORKER_MODE must enable a worker');
  const pool = new Pool();
  try {
    const client = await pool.connect();
    try { await migrate(sql => client.query(sql)); } finally { client.release(); }
    const notify = () => { void pool.query("SELECT pg_notify('fleet_jobs_changed', '')").catch(() => console.error('Worker notification failed')); };
    const count = Number(process.env.FLEET_CONCURRENCY || '1');
    if (!Number.isInteger(count) || count < 1 || count > 4) throw Error('Use one to four worker slots');
    const id = randomUUID();
    const heartbeat = () => pool.query(`INSERT INTO operations.runners (id,provider,slots) VALUES ($1,$2,$3)
      ON CONFLICT (id) DO UPDATE SET seen_at=now()`,[id,mode,count]);
    await pool.query("DELETE FROM operations.runners WHERE seen_at < now() - interval '1 day'");
    await heartbeat();
    notify();
    let pending: Promise<unknown> | undefined;
    const timer = setInterval(()=>{
      if (!pending) pending=heartbeat().catch(()=>console.error('Runner heartbeat failed')).finally(()=>{pending=undefined;});
    },10000);
    const stops = Array.from({length:count}, () => supervise(new JobStore(pool), mode, notify));
    let closing = false;
    const shutdown = async (drain = false) => {
      if (closing) return;
      closing = true;
      clearInterval(timer);
      await Promise.all(stops.map(stop => stop(drain)));
      await pending;
      await pool.query('DELETE FROM operations.runners WHERE id=$1',[id]).catch(()=>console.error('Runner status will expire'));
      notify();
      await pool.end();
    };
    process.once('SIGINT', () => { void shutdown(); });
    process.once('SIGTERM', () => { void shutdown(true); });
    if (process.connected) process.once('disconnect', () => { void shutdown(); });
  } catch (error) { await pool.end(); throw error; }
}
if (require.main === module) void main();

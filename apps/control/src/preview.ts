import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { JobStore } from './jobs';
import { ApprovalStore } from './approvals';
import { createApp } from './main';

async function preview() {
  if (process.env.PGHOST !== undefined) throw new Error('Preview refuses to run when PGHOST is set');
  const db = new PGlite();
  try {
    await migrate(sql => db.exec(sql));
    const store = new JobStore(db);
    await store.create('sample-completed', 'Sample: check the dashboard layout');
    const claimed = await store.claim(60, 'fixture');
    if (!claimed || !await store.finish(claimed.id, claimed.leaseId, 'completed', 'Sample: dashboard check completed.')) {
      throw new Error('Could not seed completed sample');
    }
    const cancelled = await store.create('sample-cancelled', 'Sample: review a draft release note');
    await store.cancel(cancelled.id);
    const { app, io } = await createApp(store, undefined, 'fixture', new ApprovalStore(db));
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      await io.close();
      await app.close();
      await db.close();
    };
    process.once('SIGINT', () => { void shutdown(); });
    process.once('SIGTERM', () => { void shutdown(); });
    await app.listen(3211, '127.0.0.1');
    console.log('Local preview: http://127.0.0.1:3211/');
  } catch (error) {
    await db.close();
    throw error;
  }
}
void preview();

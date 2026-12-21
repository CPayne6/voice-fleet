const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { workspace } = require('../../apps/control/dist/workspace');
const { openSession } = require('../../apps/runner/dist');

async function test() {
  const root = await fs.mkdtemp(join(tmpdir(), 'fleet-integration-'));
  try {
    const git = (...args) => execFileSync('git', args, {cwd:root});
    git('init','-b','main');
    await fs.writeFile(join(root,'original.txt'),'initial\n');
    git('add','original.txt');
    git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-m','test');
    Object.assign(process.env, {FLEET_REPOSITORY:root,FLEET_BASE:'main',
      FLEET_ARTIFACT_DIR:join(root,'results'),FLEET_WORKER_NETWORK:'none',
      FLEET_CHECK_JSON:'["test","-f","result.txt"]',PGPASSWORD:'must-not-propagate'});
    for (const provider of ['claude','codex']) {
      const id = randomUUID(), lease = randomUUID();
      const repo = await workspace(id,lease);
      let session;
      try {
        session = await openSession(provider,AbortSignal.timeout(60000),repo.bundle);
        await session.turn('initial task\n');
        const result = await repo.retain(await session.turn('follow up\n'));
        assert.equal(result.check,'passed');
        assert.ok(result.retained);
        const saved = JSON.parse(await fs.readFile(join(root,'results',id,lease+'.json'),'utf8'));
        assert.match(saved.patch,/\+initial task\n\+follow up/);
      } finally { await session?.close(); await repo.cleanup(); }
    }
  } finally { await fs.rm(root,{recursive:true,force:true}); }
}
test().catch(error=>{ console.error(error); process.exitCode=1; });

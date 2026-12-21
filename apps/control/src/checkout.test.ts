import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkout } from './checkout';
import { workspace } from './workspace';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runNext } from './supervisor';
import { JobStore } from './jobs';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';

test('isolated checkout returns validated patch and cleans up', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fleet-git-test-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  try {
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Test');
    await writeFile(join(root, 'readme.txt'), 'original\n');
    git('add', '.'); git('commit', '-m', 'initial');
    await assert.rejects(checkout(root, '../bad'));
    process.env.FLEET_REPOSITORY = root;
    process.env.FLEET_ARTIFACT_DIR = join(root,'artifacts');
    process.env.FLEET_BASE = 'main';
    process.env.FLEET_REPOSITORIES_JSON = '{}';
    await assert.rejects(workspace(randomUUID(),randomUUID(),'missing'),/Unknown project/);
    const image='sha256:'+'a'.repeat(64);
    const check=['npm','run','test:ci'];
    process.env.FLEET_REPOSITORIES_JSON = JSON.stringify({
      atlas:{remote:root,check,image}, invalid:{remote:root,check:'npm test'}, unpinned:{remote:root,image:'latest'}
    });
    await assert.rejects(workspace(randomUUID(),randomUUID(),'invalid'),/Invalid project check/);
    await assert.rejects(workspace(randomUUID(),randomUUID(),'unpinned'),/Invalid project image/);
    const db = new PGlite();
    try {
      await migrate(sql => db.query(sql));
      const store = new JobStore(db);
      const missing = await store.create('missing-project','do not use default','missing');
      let opened = false;
      await runNext(store,'codex',()=>{},new AbortController().signal,async()=>{
        opened = true;
        throw Error('Runner must not start');
      });
      assert.equal(opened,false);
      assert.equal((await store.list()).find(job => job.id === missing.id)?.status,'failed');
      assert.equal((await store.history(missing.id)).at(-1)?.detail,'Worker execution failed');
      const task = await store.create('race','first version','atlas');
      const finish = store.finish.bind(store);
      const attempts:string[] = [];
      store.finish = async (...args) => {
        attempts.push(args[2]);
        if (attempts.length === 1) await store.steer(task.id,'correction','second version');
        return finish(...args);
      };
      const turns:string[] = [];
      await runNext(store,'codex',()=>{},new AbortController().signal,async(_provider,_signal,_bundle,settings)=>({
        async turn(prompt:string) {
          assert.deepEqual(settings,{check,image});
          turns.push(prompt);
          return JSON.stringify({result:'done',check:turns.length===1?'failed':'passed',patch:''});
        },
        async close() {}
      }));
      assert.deepEqual(attempts,['failed','completed']);
      assert.deepEqual(turns,['first version','second version']);
      assert.deepEqual((await store.history(task.id)).at(-1)?.evidence?.checks,['Repository check passed']);
    } finally { await db.close(); }
    const id = randomUUID(), lease = randomUUID();
    const repo = await workspace(id,lease);
    try {
      assert.deepEqual(repo.settings,{});
      git('clone',repo.bundle,'worker');
      git('-C','worker','rev-parse','--verify','refs/remotes/origin/HEAD');
      const patch = 'diff --git a/readme.txt b/readme.txt\n--- a/readme.txt\n+++ b/readme.txt\n@@ -1 +1 @@\n-original\n+changed\n';
      assert.equal((await repo.retain(JSON.stringify({result:'done',patch}))).retained,true);
      const artifact = JSON.parse(await readFile(join(root,'artifacts',id,lease+'.json'),'utf8'));
      assert.equal(artifact.version,1);
      assert.equal(artifact.project,null);
      assert.equal(artifact.branch,'main');
      assert.equal(artifact.patchSha256,createHash('sha256').update(artifact.patch,'utf8').digest('hex'));
      assert.match(artifact.patch,/changed/);
      assert.ok(!JSON.stringify(artifact).includes(root));
      await writeFile(join(root,'readme.txt'),'advanced\n');
      git('add','readme.txt'); git('commit','-m','advance branch');
      git('clone','--no-local',root,'recovered');
      git('-C','recovered','checkout','--detach',artifact.base);
      const savedPatch = join(root,'saved.patch');
      await writeFile(savedPatch,artifact.patch);
      git('-C','recovered','apply','--check',savedPatch);
      git('-C','recovered','apply',savedPatch);
      assert.equal((await readFile(join(root,'recovered','readme.txt'),'utf8')).replace(/\r\n/g,'\n'),'changed\n');
      await assert.rejects(repo.retain(JSON.stringify({result:'bad',patch:patch.replaceAll('readme.txt','../outside')})));
    } finally { await repo.cleanup(); }
    const copy = await checkout(root, 'main');
    try {
      assert.match(copy.sha, /^[a-f0-9]{40,64}$/);
      await writeFile(join(copy.dir, 'new.txt'), 'new content\n');
      assert.match(await copy.patch(), /new content/);
      await mkdir(join(copy.dir, '.github'));
      await writeFile(join(copy.dir, '.github', 'workflow.yml'), 'blocked');
      await assert.rejects(copy.patch());
    } finally { await copy.cleanup(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});



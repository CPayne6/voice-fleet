import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { publicationTarget, publishDraft } from './publish';

test('only exact configured GitHub repositories qualify for drafts',()=>{
  const allowed='org/site,org/tool';
  assert.equal(publicationTarget('https://github.com/org/site.git',allowed),'org/site');
  for(const url of ['/srv/git/site','https://github.com/org/sites','https://github.com/org/site/issues',
    'https://github.com.evil.test/org/site','https://user@github.com/org/site','https://github.com/org/site?ref=other']) {
    assert.equal(publicationTarget(url,allowed),undefined);
  }
});

test('draft uses a task branch and private host credential only for publishing',{skip:process.platform==='win32'},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'draft-test-'));
  const file=join(dir,'credential');
  const id=randomUUID(), remote='https://github.com/org/site.git';
  process.env.FLEET_DRAFT_REPOS='org/site';
  process.env.FLEET_GITHUB_TOKEN_FILE=file;
  try {
    await writeFile(file,'fixture-credential',{mode:0o600});
    const git=(...args:string[])=>execFileSync('git',args,{cwd:dir,encoding:'utf8',env:{
      PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'
    }}).trim();
    git('init','-q','-b','main');
    git('init','-q','--bare','local.git');
    await writeFile(join(dir,'change.txt'),'verified patch');
    git('add','change.txt');
    const calls:string[][]=[];
    const run=async (program:string,args:string[],env:NodeJS.ProcessEnv)=>{
      assert.equal(env.GH_TOKEN,calls.length?'fixture-credential':undefined);
      assert.equal(env.PGPASSWORD,undefined);
      assert.ok(!args.join(' ').includes('fixture-credential'));
      calls.push([program,...args]);
      if(program==='gh') return 'https://github.com/org/site/pull/12';
      assert.equal(program,'git');
      if(args.includes('push')) {
        assert.equal(args.at(-2),remote);
        return git(...args.slice(0,-2),'./local.git',args.at(-1)!);
      }
      return git(...args);
    };
    assert.equal(await publishDraft(dir,remote,'main',id,4,run),'https://github.com/org/site/pull/12');
    assert.equal(calls.length,3);
    assert.equal(git('--git-dir=local.git','show','refs/heads/fleet/task-'+id+':change.txt'),'verified patch');
    assert.ok(calls[1].includes('HEAD:refs/heads/fleet/task-'+id));
    assert.ok(!calls[1].some(arg=>arg.includes('force')));
    assert.deepEqual(calls[2].slice(0,4),['gh','pr','create','--draft']);
    assert.equal(await publishDraft(dir,remote+'x','main',id,4,run),undefined);
    await chmod(file,0o644);
    await assert.rejects(publishDraft(dir,remote,'main',id,4,run),/private/);
    assert.equal(calls.length,3);
  } finally {await rm(dir,{recursive:true,force:true});}
});

import { chmod, mkdir, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { checkout } from './checkout';
import { repositoryFor } from './projects';
import { publishDraft } from './publish';

export async function workspace(job: string, lease: string, project?: string | null) {
  const {remote,base,settings} = repositoryFor(project);
  const output = process.env.FLEET_ARTIFACT_DIR;
  if (!remote || !output || !isAbsolute(output) || ![job,lease].every(id => /^[a-f0-9-]{36}$/i.test(id))) throw Error('Invalid workspace configuration');
  const source = await checkout(remote, base);
  const bundle = join(source.dir,'..','source.bundle');
  const git = (...args:string[]) => promisify(execFile)('git', ['-c','core.hooksPath=/dev/null',...args], {
    cwd:source.dir, timeout:30000, env:{PATH:process.env.PATH, SYSTEMROOT:process.env.SYSTEMROOT, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'}
  });
  try {
    await git('bundle','create',bundle,'HEAD','--branches');
    await chmod(bundle,0o644);
    const publish = (task:number) => publishDraft(source.dir,remote,base,job,task);
    return {bundle, settings, publish, cleanup:source.cleanup, async retain(raw:string) {
      const {result,patch,check = 'skipped'} = JSON.parse(raw);
      if (typeof result !== 'string' || typeof patch !== 'string' || Buffer.byteLength(patch)>262144) throw Error('Invalid worker response');
      const file = join(source.dir,'..','candidate.patch');
      await git('reset','--hard',source.sha);
      await git('clean','-fdx');
      if (patch) {
        await writeFile(file,patch);
        await git('apply','--index','--whitespace=nowarn','--',file);
      }
      const verified = await source.patch();
      const dir = join(output,job);
      await mkdir(dir,{recursive:true,mode:0o700});
      const path = join(dir,lease+'.json');
      await writeFile(path+'.tmp',JSON.stringify({version:1,project:project ?? null,branch:base,base:source.sha,patch:verified,patchSha256:createHash('sha256').update(verified, 'utf8').digest('hex'),check}),{mode:0o600});
      await rename(path+'.tmp',path);
      return {result:result as string, retained:verified.length>0, check};
    }};
  } catch (error) { await source.cleanup(); throw error; }
}


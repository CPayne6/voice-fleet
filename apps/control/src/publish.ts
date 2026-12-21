import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

type Execute = (program:string,args:string[],env:NodeJS.ProcessEnv) => Promise<string>;

export function publicationTarget(remote:string, enabled = process.env.FLEET_DRAFT_REPOS) {
  const repo = remote.match(/^https:\/\/github\.com\/([a-zA-Z0-9][\w-]*\/[a-zA-Z0-9][\w.-]*?)(?:\.git)?$/)?.[1];
  return repo && enabled?.split(',').some(name=>name.trim()===repo) ? repo : undefined;
}

export async function publishDraft(dir:string, remote:string, base:string, id:string, task:number,
  execute:Execute = async (program,args,env) => (await promisify(execFile)(program,args,{
    cwd:dir,env,timeout:30000,windowsHide:true
  })).stdout.trim()) {
  const repo=publicationTarget(remote);
  if (!repo) return undefined;
  const file=process.env.FLEET_GITHUB_TOKEN_FILE;
  if (!file || !isAbsolute(file) || !/^[a-f0-9-]{36}$/.test(id) || !Number.isSafeInteger(task)) throw Error('Invalid draft settings');
  const stat=await lstat(file);
  if (!stat.isFile() || (stat.mode & 0o077) || stat.size>4096) throw Error('Expected private GitHub credential file');
  const token=(await readFile(file,'utf8')).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw Error('Invalid GitHub credential');
  const env={PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',
    GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',HOME:dir+'/../publisher-home'};
  const branch='fleet/task-'+id;
  const title='Voice Fleet task '+task;
  const git=['-c','core.hooksPath=/dev/null'];
  await execute('git',[...git,'-c','user.name=Voice Fleet','-c','user.email=voice-fleet@users.noreply.github.com',
    'commit','--no-gpg-sign','-m',title],env);
  const auth={...env,GH_TOKEN:token};
  await execute('git',[...git,'-c','http.followRedirects=false','-c','credential.helper=',
    '-c','credential.helper=!gh auth git-credential','push','--',remote,'HEAD:refs/heads/'+branch],auth);
  const url=await execute('gh',['pr','create','--draft','--repo',repo,'--base',base,'--head',branch,
    '--title',title,'--body','Automated change from a completed Voice Fleet task. The configured repository check passed.'],auth);
  const prefix='https://github.com/'+repo+'/pull/';
  if (!url.startsWith(prefix) || !/^[1-9]\d*$/.test(url.slice(prefix.length))) throw Error('Unconfirmed draft');
  return url;
}

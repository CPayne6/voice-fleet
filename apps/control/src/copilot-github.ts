import {createHash, randomBytes} from 'node:crypto';

// GitHub App user-to-server OAuth and the public-preview agent tasks API.
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app
// https://docs.github.com/en/rest/agent-tasks/agent-tasks
export type CopilotTokens = {accessToken:string; refreshToken:string; expiresAt:number; refreshExpiresAt:number};
export type GithubAppConfig = {clientId:string; clientSecret:string; callback:string};
const tokenPattern=/^[A-Za-z0-9_\-]{8,1024}$/;
const repoPattern=/^[A-Za-z0-9_.-]{1,100}$/;
const api='https://api.github.com';
function configCheck(config:GithubAppConfig) {
 const u=new URL(config.callback);
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!u.pathname.startsWith('/')||!/^[A-Za-z0-9_.-]{8,200}$/.test(config.clientId)||!tokenPattern.test(config.clientSecret))throw Error('Invalid GitHub App configuration');
}
function tokens(row:any,now=Date.now()):CopilotTokens {
 if(!row||!tokenPattern.test(row.access_token)||!tokenPattern.test(row.refresh_token)||!Number.isSafeInteger(row.expires_in)||row.expires_in<60||row.expires_in>86400||!Number.isSafeInteger(row.refresh_token_expires_in)||row.refresh_token_expires_in<60||row.refresh_token_expires_in>31622400)throw Error('GitHub authorization failed');
 return {accessToken:row.access_token,refreshToken:row.refresh_token,expiresAt:now+row.expires_in*1000,refreshExpiresAt:now+row.refresh_token_expires_in*1000};
}
async function json(url:string,init:RequestInit,fetcher:typeof fetch):Promise<any> {
 const response=await fetcher(url,{...init,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error('GitHub request denied or unavailable');
 const text=await response.text();if(Buffer.byteLength(text)>1024*1024)throw Error('GitHub response too large');
 try{return JSON.parse(text)}catch{throw Error('GitHub response invalid');}
}
export function beginGithubAuthorization(config:GithubAppConfig) {
 configCheck(config);const state=randomBytes(32).toString('base64url'),verifier=randomBytes(32).toString('base64url');
 const url=new URL('https://github.com/login/oauth/authorize');url.search=new URLSearchParams({client_id:config.clientId,redirect_uri:config.callback,state,scope:'offline_access',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}).toString();
 return {url:url.toString(),state,verifier};
}
async function oauth(config:GithubAppConfig,body:Record<string,string>,fetcher:typeof fetch):Promise<CopilotTokens> {
 configCheck(config);const row=await json('https://github.com/login/oauth/access_token',{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({client_id:config.clientId,client_secret:config.clientSecret,...body})},fetcher);return tokens(row);
}
export async function exchangeGithubCode(config:GithubAppConfig,code:string,verifier:string,fetcher:typeof fetch=fetch):Promise<CopilotTokens> {
 if(!tokenPattern.test(code)||!/^[A-Za-z0-9_-]{43,128}$/.test(verifier))throw Error('Invalid authorization response');
 return oauth(config,{code,code_verifier:verifier,redirect_uri:config.callback},fetcher);
}
export async function refreshGithubToken(config:GithubAppConfig,refreshToken:string,fetcher:typeof fetch=fetch):Promise<CopilotTokens> {
 if(!tokenPattern.test(refreshToken))throw Error('Invalid refresh credential');return oauth(config,{grant_type:'refresh_token',refresh_token:refreshToken},fetcher);
}
async function get(path:string,accessToken:string,fetcher:typeof fetch):Promise<any> {
 if(!tokenPattern.test(accessToken))throw Error('Invalid authorization');return json(api+path,{method:'GET',headers:{accept:'application/vnd.github+json','x-github-api-version':'2022-11-28',authorization:'Bearer '+accessToken}},fetcher);
}
export async function githubAccount(accessToken:string,fetcher:typeof fetch=fetch):Promise<number> {const row=await get('/user',accessToken,fetcher);if(!Number.isSafeInteger(row.id)||row.id<1)throw Error('Invalid GitHub identity');return row.id;}
export async function listCopilotTasks(accessToken:string,owner:string,repo:string,fetcher:typeof fetch=fetch):Promise<Array<{id:string;state:string}>> {
 if(!repoPattern.test(owner)||!repoPattern.test(repo)||owner==='.'||owner==='..'||repo==='.'||repo==='..')throw Error('Invalid repository');
 const row=await get(`/agents/repos/${owner}/${repo}/tasks?per_page=30`,accessToken,fetcher);if(!Array.isArray(row.tasks)||row.tasks.length>100)throw Error('Invalid task list');
 return row.tasks.map((task:any)=>{if(typeof task.id!=='string'||! /^[a-f0-9-]{36}$/i.test(task.id)||!['queued','in_progress','completed','failed','idle','waiting_for_user','timed_out','cancelled'].includes(task.state))throw Error('Invalid task');return {id:task.id,state:task.state};});
}
export class CopilotTaskOutcomeUnknown extends Error { constructor(){super('Task outcome unknown; reconcile before retrying');} }
export async function startCopilotTask(accessToken:string,owner:string,repo:string,prompt:string,baseRef:string,fetcher:typeof fetch=fetch):Promise<{id:string;state:string}> {
 if(!tokenPattern.test(accessToken)||!repoPattern.test(owner)||!repoPattern.test(repo)||[owner,repo].some(x=>x==='.'||x==='..')||typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>8192||! /^(?!.*\.\.)(?!.*\/$)[A-Za-z0-9_./-]{1,200}$/.test(baseRef))throw Error('Invalid task request');
 let row:any;try{row=await json(`${api}/agents/repos/${owner}/${repo}/tasks`,{method:'POST',headers:{accept:'application/vnd.github+json','x-github-api-version':'2022-11-28','content-type':'application/json',authorization:'Bearer '+accessToken},body:JSON.stringify({prompt,base_ref:baseRef,create_pull_request:false})},fetcher);}catch{throw new CopilotTaskOutcomeUnknown();}
 if(typeof row.id!=='string'||! /^[a-f0-9-]{36}$/i.test(row.id)||!['queued','in_progress','completed','failed','idle','waiting_for_user','timed_out','cancelled'].includes(row.state))throw new CopilotTaskOutcomeUnknown();return {id:row.id,state:row.state};
}
export type GitHubRepository = {installationId:number;repositoryId:number;owner:string;repo:string};
export async function listGithubRepositories(accessToken:string,fetcher:typeof fetch=fetch):Promise<GitHubRepository[]> {
 const result:GitHubRepository[]=[];
 const installations=await get('/user/installations?per_page=100',accessToken,fetcher);
 if(!Array.isArray(installations.installations)||installations.installations.length>100||Number(installations.total_count)>100)throw Error('Too many installations');
 for(const item of installations.installations){
  if(!Number.isSafeInteger(item.id)||item.id<1)throw Error('Invalid installation');
  const rows=await get(`/user/installations/${item.id}/repositories?per_page=100`,accessToken,fetcher);
  if(!Array.isArray(rows.repositories)||rows.repositories.length>100||Number(rows.total_count)>100)throw Error('Too many repositories');
  for(const row of rows.repositories){const owner=row.owner?.login,repo=row.name;if(!Number.isSafeInteger(row.id)||row.id<1||typeof owner!=='string'||typeof repo!=='string'||!repoPattern.test(owner)||!repoPattern.test(repo)||[owner,repo].some(x=>x==='.'||x==='..'))throw Error('Invalid repository');result.push({installationId:item.id,repositoryId:row.id,owner,repo});}
 }
 return result;
}

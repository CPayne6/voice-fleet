// Local demonstration provider: one fixed session, private bounded notes, no shell.
import { open, readFile, rename, mkdir, unlink, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const directory = join(homedir(), '.fleet-reference');
const stateFile = join(directory, 'notes.json');
const lockFile = join(directory, 'notes.lock');
const valid = (s,n) => typeof s === 'string' && s.length > 0 && s.length <= n && !/[\x00-\x1f\x7f]/.test(s);
async function directoryCheck() {
  try { await mkdir(directory, {mode:0o700}); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw Error('Reference directory must be private');
}
async function load() {
  const stat = await lstat(stateFile);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) || stat.size > 4_000_000) throw Error('Reference state unavailable');
  const state = JSON.parse(await readFile(stateFile,'utf8'));
  if (!valid(state.sessionId,128) || !valid(state.generation,128) || !Array.isArray(state.notes) || state.notes.length > 1000) throw Error('Invalid reference state');
  return state;
}
async function locked(fn) {
  await directoryCheck();
  const lock = await open(lockFile,'wx',0o600);
  try { return await fn(); } finally { await lock.close(); await unlink(lockFile); }
}
async function persist(state) {
  const temporary = join(directory, '.notes-' + randomUUID());
  let file;
  try {
    file = await open(temporary,'wx',0o600);
    await file.writeFile(JSON.stringify(state)); await file.sync(); await file.close(); file = undefined;
    await rename(temporary,stateFile);
    const dir = await open(directory,'r'); try { await dir.sync(); } finally { await dir.close(); }
  } finally { if(file)await file.close(); await unlink(temporary).catch(()=>{}); }
}
export async function snapshot(sessionId,generation) {
  const state = await load();
  if (state.sessionId !== sessionId || state.generation !== generation) throw Error('Stale session');
  return {sessionId,generation,state:'running',canFollowUp:state.allowFollowup === true,summary:`${state.notes.length} notes saved locally.`};
}
export async function acceptIfGeneration({sessionId,expectedGeneration,message,idempotencyKey}) {
  if (!valid(message,2000) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(idempotencyKey)) throw Error('Invalid note');
  return locked(async()=>{
    const state=await load();
    if(state.sessionId!==sessionId || state.generation!==expectedGeneration || state.allowFollowup !== true) throw Error('Stale session or follow-up disabled');
    const prior=state.notes.find(note=>note.key===idempotencyKey);
    if(prior){if(prior.message!==message)throw Error('Conflicting request');return {kind:'replayed',sessionId,generation:expectedGeneration,idempotencyKey,requestId:prior.id,response:'That note was already saved.'};}
    if(state.notes.length>=1000)throw Error('Note limit reached');
    const id=randomUUID();state.notes.push({key:idempotencyKey,id,message});await persist(state);
    return {kind:'accepted',sessionId,generation:expectedGeneration,idempotencyKey,requestId:id,response:'Saved your note locally.'};
  });
}
async function init(sessionId,generation,grant) {
  if(!valid(sessionId,128)||!valid(generation,128)||!['read','followup'].includes(grant))throw Error('Provide session ID, generation and grant');
  await locked(async()=>{const file=await open(stateFile,'wx',0o600);try{await file.writeFile(JSON.stringify({sessionId,generation,allowFollowup:grant === 'followup',notes:[]}));await file.sync()}finally{await file.close()}});
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command,sessionId,generation,grant]=process.argv.slice(2);
  if(command!=='init'||process.argv.length!==6) { console.error('Usage: node reference.mjs init SESSION GENERATION read|followup');process.exitCode=1; }
  else init(sessionId,generation,grant).then(()=>console.log('Private reference session created.')).catch(()=>{console.error('Could not initialize reference session.');process.exitCode=1});
}

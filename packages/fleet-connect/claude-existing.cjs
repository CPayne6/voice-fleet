'use strict';
// One-use correlation between Claude's PreToolUse hook and the matching MCP call.
// Only same-user local processes are in this trust boundary.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { store, load } = require('./state.cjs');

const names = new Set(['link_this_chat','wait_for_phone','reply_to_phone','list_delegates','delegate_to_agent','check_delegation','disconnect']);
const ttl = 30000;
function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!value || typeof value !== 'object') throw Error('Invalid input');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function argsDigest(args) {
  const json = canonical(args);
  if (Buffer.byteLength(json) > 8192) throw Error('Invalid input');
  return hash(json);
}
function directory(home = os.homedir()) { return path.join(home, '.fleet-connect', 'native-hooks'); }
function tool(value) {
  if (typeof value !== 'string') return null;
  const match = /^mcp__plugin_fleet-connect_fleet-connect__(link_this_chat|wait_for_phone|reply_to_phone|list_delegates|delegate_to_agent|check_delegation|disconnect)$/.exec(value);
  return match?.[1] ?? null;
}
function issue(input, { home = os.homedir(), now = Date.now } = {}) {
  const name = tool(input?.tool_name);
  if (!name || input.hook_event_name !== 'PreToolUse' || input.agent_id || typeof input.session_id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input.session_id) || typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd) || !input.tool_input || typeof input.tool_input !== 'object' || Array.isArray(input.tool_input)) throw Error('Unavailable');
  const workspace = fs.realpathSync(input.cwd);
  if (!fs.statSync(workspace).isDirectory()) throw Error('Unavailable');
  const args = {...input.tool_input}; delete args._fleetProof;
  const proof = crypto.randomBytes(32).toString('base64url');
  const dir = directory(home);
  fs.mkdirSync(dir, {recursive:true,mode:0o700});
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.platform !== 'win32' && (stat.mode & 0o077))) throw Error('Unavailable');
  // Stale records contain only protected identity and a digest; prune a bounded set.
  for (const entry of fs.readdirSync(dir).slice(0,256)) {
    if (!/^(?:[a-f0-9]{64}\.json|\.claim-[a-f0-9-]{36})$/i.test(entry)) continue;
    const file = path.join(dir,entry);
    try { if (now() - fs.lstatSync(file).mtimeMs > ttl) fs.unlinkSync(file); } catch {}
  }
  if (fs.readdirSync(dir).length >= 256) throw Error('Unavailable');
  store(path.join(dir,hash(proof)+'.json'), { sessionId:input.session_id,workspace,name,digest:argsDigest(args),created:now() }, {create:true});
  return {...args,_fleetProof:proof};
}
function claudeIdentity({ params, home = os.homedir(), now = Date.now } = {}) {
  try {
    const name=params?.name, input=params?.arguments;
    if (!names.has(name) || !input || typeof input !== 'object' || Array.isArray(input) || !/^[A-Za-z0-9_-]{43}$/.test(input._fleetProof || '')) return null;
    const args={...input}; const proof=args._fleetProof; delete args._fleetProof;
    const dir=directory(home), file=path.join(dir,hash(proof)+'.json'), claimed=path.join(dir,'.claim-'+crypto.randomUUID());
    fs.renameSync(file,claimed);
    let record;
    try { record=load(claimed); } finally { try { fs.unlinkSync(claimed); } catch {} }
    const age=now()-record.created;
    if (!Number.isFinite(age) || age<0 || age>ttl || record.name!==name || record.digest!==argsDigest(args) || typeof record.sessionId!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(record.sessionId) || typeof record.workspace!=='string' || !path.isAbsolute(record.workspace)) return null;
    return { localIdentity:'claude:'+record.sessionId, workspace:record.workspace };
  } catch { return null; }
}
module.exports={issue,claudeIdentity};

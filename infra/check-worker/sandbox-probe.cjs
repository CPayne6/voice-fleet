// Run only in a fresh CI worker container after a client fixture failure.
// No server, mounted repository, provider configuration or user profile.
const {spawnSync} = require('node:child_process');
const {mkdtempSync, mkdirSync, writeFileSync, readFileSync} = require('node:fs');

const home = mkdtempSync('/tmp/fleet-probe-');
const cwd = home + '/repo';
mkdirSync(cwd);
const env = {HOME: home, CODEX_HOME: home, PATH: process.env.PATH};
function probe(label, command, args) {
  const result = spawnSync(command, args, {cwd, env, encoding: 'utf8', timeout: 15000});
  // Only fixed classifications are safe for a public workflow log.
  const categories = [
    [/bwrap|bubblewrap/i, 'bubblewrap'],
    [/user namespace|unprivileged userns/i, 'user-namespace'],
    [/operation not permitted|os error 1\b/i, 'operation-not-permitted'],
    [/permission denied/i, 'permission-denied'],
    [/no such file or directory/i, 'missing-file'],
    [/unexpected argument|usage: codex/i, 'cli-syntax'],
    [/filesystem restrictions|file system isolation/i, 'filesystem-restrictions'],
  ].filter(([pattern]) => pattern.test(result.stderr)).map(([, name]) => name);
  const status = result.error ? (result.error.code === 'ENOENT' ? 'unavailable' : 'launch-error')
    : result.status === 0 ? 'passed' : 'failed';
  console.log(label, status, ...categories);
}

writeFileSync(cwd + '/control', 'test');
console.log('Direct workspace write passed');
probe('New user namespace', 'unshare', ['--user', '--', '/bin/true']);
probe('Codex workspace-write', 'codex', ['-c', 'sandbox_mode="workspace-write"', 'sandbox',
  '--', '/bin/sh', '-ec', 'printf test > sandbox-write']);
let written = false;
try { written = readFileSync(cwd + '/sandbox-write', 'utf8') === 'test'; } catch {}
console.log('Sandbox workspace file', written ? 'verified' : 'missing or incorrect');

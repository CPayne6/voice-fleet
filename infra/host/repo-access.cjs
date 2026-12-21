'use strict';
const { execFileSync } = require('node:child_process');
const { isAbsolute } = require('node:path');

function check(repo, branch) {
  if (!repo || !isAbsolute(repo) || repo.startsWith('-')) throw Error('Provide an absolute local repository path');
  if (!branch || branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.includes('..') || branch.includes('@{') || branch.includes('//') || /[\s~^:?*\[\\\x00-\x1f\x7f]/.test(branch) || branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))) throw Error('Invalid base branch');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', GIT_SSH_COMMAND: 'false' };
  const out = execFileSync('git', ['-c', 'protocol.file.allow=always', 'ls-remote', '--heads', '--', repo, 'refs/heads/' + branch], { env, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
  const match = /^([0-9a-f]{40}|[0-9a-f]{64})\t([^\r\n]+)\r?\n?$/i.exec(out);
  if (!match || match[2] !== 'refs/heads/' + branch) throw Error('Branch not found');
  return match[1];
}
module.exports = { check };
if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw Error('Usage: node repo-access.cjs ABSOLUTE_LOCAL_REPOSITORY BRANCH');
    const sha = check(process.argv[2], process.argv[3]);
    console.log(`Repository and branch accessible: ${sha}`);
  } catch (error) { console.error(`Repository check failed: ${error.message}`); process.exitCode = 1; }
}

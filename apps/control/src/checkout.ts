import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const exec = promisify(execFile);
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', GIT_SSH_COMMAND: 'false' };
async function git(args: string[], cwd?: string, maxBuffer = 2 * 1024 * 1024): Promise<string> {
  return (await exec('git', args, { cwd, env, maxBuffer, encoding: 'utf8' })).stdout;
}

export async function checkout(remote: string, base: string): Promise<{dir: string; sha: string; patch: () => Promise<string>; cleanup: () => Promise<void>}> {
  if (!isAbsolute(remote) && !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(remote)) throw new Error('Invalid repository remote');
  if (!base || base.startsWith('-') || base.startsWith('/') || base.endsWith('/') || base.includes('..') || base.includes('@{') || base.includes('//') || /[\s~^:?*\[\\\x00-\x1f\x7f]/.test(base) || base.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))) throw new Error('Invalid base branch');
  const root = await mkdtemp(join(tmpdir(), 'voice-fleet-checkout-'));
  const dir = join(root, 'repo');
  let cleaned = false;
  const cleanup = async () => { if (!cleaned) { await rm(root, { recursive: true, force: true }); cleaned = true; } };
  try {
    await git(['-c', 'protocol.file.allow=always', 'clone', '--no-local', '--single-branch', '--branch', base, '--', remote, dir]);
    const sha = (await git(['rev-parse', '--verify', 'HEAD^{commit}'], dir)).trim();
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error('Invalid commit');
    return { dir, sha, cleanup, patch: async () => {
      await git(['add', '-A', '--', '.'], dir);
      const entries = await git(['diff', '--cached', '--raw', '-z', '--no-renames', sha, '--'], dir);
      const parts = entries.split('\0');
      for (let i = 0; i + 1 < parts.length && parts[i]; i += 2) {
        const header = parts[i];
        const path = parts[i + 1];
        const match = /^:([0-7]{6}) ([0-7]{6}) /.exec(header);
        if (!match || ['120000', '160000'].includes(match[1]) || ['120000', '160000'].includes(match[2]) || path.split('/').some(component => component.toLowerCase() === '.github')) throw new Error('Unsupported patch content');
      }
      const stats = await git(['diff', '--cached', '--numstat', '-z', '--no-renames', sha, '--'], dir);
      if (stats.split('\0').some(line => line && /^-\t-\t/.test(line))) throw new Error('Binary patches are not supported');
      const output = await git(['diff', '--cached', '--no-ext-diff', '--no-renames', '--binary', sha, '--'], dir);
      if (Buffer.byteLength(output, 'utf8') > 256 * 1024) throw new Error('Patch exceeds size limit');
      return output;
    } };
  } catch (error) { await cleanup(); throw error; }
}

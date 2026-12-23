import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { invocation, pairedInvocation, providerSessionId } from './provider';
import { projectProviderEvents } from '@fleet/agent-sdk';

export type Provider = 'claude' | 'codex' | 'fixture';
const LIMIT = 1024 * 1024;
export function pinnedImage(value: string | undefined): value is string {
  return !!value && /^(?:[a-zA-Z0-9][a-zA-Z0-9._/:\-]*@)?sha256:[a-f0-9]{64}$/.test(value);
}

export function parseResult(provider: 'claude' | 'codex', stdout: string): string {
  let result = '';
  let failed = false;
  let completed = provider === 'claude';
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const event = JSON.parse(line) as any;
    if (provider === 'claude' && event.type === 'result') {
      if (event.is_error || event.subtype !== 'success') failed = true;
      else if (typeof event.result === 'string') result = event.result;
    }
    if (provider === 'codex') {
      if (event.type === 'turn.completed') completed = true;
      if (event.type === 'turn.failed' || event.type === 'error') failed = true;
      if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') result = event.item.text;
    }
  }
  if (failed || !completed || !result.trim()) throw new Error('Worker did not return a successful result');
  return result.trim().slice(0, 10000);
}

function command(args: string[], input: string, signal: AbortSignal, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Worker aborted'));
    const socket = process.env.DOCKER_HOST;
    if (socket && !/^unix:\/\/\/[^\x00\r\n]+$/.test(socket)) return reject(new Error('DOCKER_HOST must be a Unix socket'));
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, ...(socket ? { DOCKER_HOST: socket } : {}) } });
    let output = ''; let errors = ''; let done = false;
    const finish = (error?: Error) => {
      if (done) return; done = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
      if (error) { child.kill(); reject(error); } else resolve(output);
    };
    const abort = () => finish(new Error('Worker aborted'));
    const timer = setTimeout(() => finish(new Error('Worker timed out')), timeout);
    signal.addEventListener('abort', abort, { once: true });
    child.on('error', error => finish(error));
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); if (output.length > LIMIT) finish(new Error('Worker output limit exceeded')); });
    child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString(); if (errors.length > LIMIT) finish(new Error('Worker output limit exceeded')); });
    child.stdin.on('error', () => {});
    child.on('close', code => finish(code === 0 ? undefined : new Error(`Worker failed (${code}): ${errors.slice(0, 1000)}`)));
    child.stdin.end(input);
  });
}

export async function runWorker(provider: Provider, goal: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new Error('Worker aborted');
  if (provider === 'fixture') {
    const dir = await mkdtemp(join(tmpdir(), 'fleet-worker-'));
    try {
      const path = join(dir, 'check.txt');
      await writeFile(path, 'fleet fixture\n');
      if (await readFile(path, 'utf8') !== 'fleet fixture\n' || signal.aborted) throw new Error('Fixture failed');
      return 'Fixture passed';
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  const image = process.env.FLEET_WORKER_IMAGE;
  if (!pinnedImage(image)) throw new Error('FLEET_WORKER_IMAGE must be pinned by sha256 digest');
  const network = process.env.FLEET_WORKER_NETWORK || 'none';
  if (network !== 'none') {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(network) || ['host', 'bridge', 'default'].includes(network)) throw new Error('Invalid worker network');
    const info = JSON.parse(await command(['network', 'inspect', network], '', signal, 10000)) as Array<{ Internal?: boolean; Name?: string }>;
    if (info.length !== 1 || info[0].Internal !== true || info[0].Name !== network) throw new Error('Worker network must be internal');
  }
  const name = `fleet-worker-${randomUUID()}`;
  const args = ['run', '--rm', '-i', '--name', name, '--pull', 'never', '--network', network, '--user', '65532:65532', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '1g', '--pids-limit', '128', '--cpus', '1', '--workdir', '/workspace', image,
    ...(provider === 'claude' ? ['claude', '-p', '--verbose', '--output-format', 'stream-json'] : ['codex', 'exec', '--json', '-'])];
  try { return parseResult(provider, await command(args, goal, signal, 120000)); }
  finally {
    const cleanup = new AbortController();
    try { await command(['rm', '-f', name], '', cleanup.signal, 10000); } catch { /* Container may already be removed. */ }
  }
}

export async function openSession(provider: Provider, signal: AbortSignal): Promise<{ turn: (prompt: string) => Promise<string>; close: () => Promise<void> }> {
  if (signal.aborted) throw new Error('Worker aborted');
  let closed = false;
  let busy = false;
  let turns = 0;
  let providerId: string | undefined;
  let dir: string | undefined;
  let name: string | undefined;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true;
    signal.removeEventListener('abort', onAbort);
    closing = (async () => {
      if (dir) await rm(dir, { recursive: true, force: true });
      if (name) {
        const cleanup = new AbortController();
        try { await command(['rm', '-f', name], '', cleanup.signal, 10000); } catch { /* Already removed or unavailable. */ }
      }
    })();
    return closing;
  };
  const onAbort = () => { void close(); };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (provider === 'fixture') {
      dir = await mkdtemp(join(tmpdir(), 'fleet-session-'));
      if (closed || signal.aborted) { await rm(dir, { recursive: true, force: true }); throw new Error('Worker aborted'); }
    } else {
      const image = process.env.FLEET_WORKER_IMAGE;
      if (!pinnedImage(image)) throw new Error('FLEET_WORKER_IMAGE must be pinned by sha256 digest');
      const network = process.env.FLEET_WORKER_NETWORK || 'none';
      if (network !== 'none') {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(network) || ['host', 'bridge', 'default'].includes(network)) throw new Error('Invalid worker network');
        const info = JSON.parse(await command(['network', 'inspect', network], '', signal, 10000)) as Array<{ Internal?: boolean; Name?: string }>;
        if (info.length !== 1 || info[0].Internal !== true || info[0].Name !== network) throw new Error('Worker network must be internal');
      }
      name = `fleet-session-${randomUUID()}`;
      await command(['create', '--name', name, '--pull', 'never', '--network', network, '--user', '65532:65532', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '1g', '--pids-limit', '128', '--cpus', '1', '--workdir', '/workspace', '--env', 'HOME=/workspace/.home', '--entrypoint', 'sleep', image, 'infinity'], '', signal, 30000);
      await command(['start', name], '', signal, 30000);
      const bundle = process.env.FLEET_BUNDLE;
      if (!bundle) throw Error('Repository bundle required');
      await command(['cp', bundle, name + ':/tmp/source.bundle'], '', signal, 30000);
      await command(['exec', name, 'git', 'clone', '--quiet', '/tmp/source.bundle', '/workspace/project'], '', signal, 30000);
    }
  } catch (error) { await close(); throw error; }
  return {
    async turn(prompt: string): Promise<string> {
      if (closed || signal.aborted) throw new Error('Session closed');
      if (busy) throw new Error('Session already has a running turn');
      busy = true;
      try {
        if (provider === 'fixture') {
          const path = join(dir!, 'check.txt');
          if (turns === 0) await writeFile(path, 'fleet fixture\n', { flag: 'wx' });
          if (await readFile(path, 'utf8') !== 'fleet fixture\n' || closed || signal.aborted) throw new Error('Fixture failed');
          return turns++ === 0 ? 'Fixture passed' : 'Follow-up verified in same workspace';
        }
        const {args,env:settings} = providerId ? pairedInvocation(provider,providerId) : invocation(provider,false);
        const env = Object.entries(settings).flatMap(([key,value])=>['-e',key+'='+value]);
        const stream = await command(['exec', '-i', '-w', '/workspace/project', ...env, name!, ...args], prompt, signal, 120000);
        const observedId = providerSessionId(provider,stream);
        if (providerId && observedId !== providerId) throw Error('Provider session identity changed');
        providerId = observedId;
        const result = parseResult(provider,stream);
        const git = (args: string[]) => command(['exec','-w','/workspace/project',name!,'git',...args], '',signal,30000);
        let check: 'passed'|'failed'|'skipped' = 'skipped';
        if (process.env.FLEET_CHECK_JSON) {
          const argv = JSON.parse(process.env.FLEET_CHECK_JSON);
          if (!Array.isArray(argv) || !argv.length || !argv.every(s=>typeof s === 'string' && s.length)) throw Error('Invalid check argv');
          try {
            await command(['exec','-w','/workspace/project',name!, ...argv],'',signal,120000);
            check = 'passed';
          } catch { signal.throwIfAborted(); check = 'failed'; }
        }
        await git(['add','-A','--','.']);
        const patch = await git(['diff','--cached','--binary','--no-ext-diff','--no-renames','--no-textconv','refs/remotes/origin/HEAD','--']);
        turns++;
        return JSON.stringify({ result, patch, check, events: projectProviderEvents(provider,stream) });
      } catch (error) { await close(); throw error; }
      finally { busy = false; }
    },
    close,
  };
}


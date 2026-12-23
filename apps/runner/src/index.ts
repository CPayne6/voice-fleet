import { fork } from 'node:child_process';
import { join } from 'node:path';
export { parseResult, pinnedImage } from './worker';
export { projectProviderEvents } from '@fleet/agent-sdk';
export type { ProviderTurnEvent } from '@fleet/agent-sdk';
export type { Provider } from './worker';
import type { Provider } from './worker';

type Session = { turn: (prompt: string) => Promise<string>; close: () => Promise<void> };
export interface SessionSettings { check?: string[]; image?: string }
export async function openSession(provider: Provider, signal: AbortSignal, bundle?: string, settings: SessionSettings = {}): Promise<Session> {
  if (signal.aborted) throw new Error('Worker aborted');
  const child = fork(join(__dirname, 'process.js'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {
    FLEET_BUNDLE: bundle, PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT,
    FLEET_WORKER_IMAGE: settings.image ?? process.env.FLEET_WORKER_IMAGE, FLEET_WORKER_NETWORK: process.env.FLEET_WORKER_NETWORK,
    DOCKER_HOST: process.env.DOCKER_HOST, FLEET_CHECK_JSON: settings.check ? JSON.stringify(settings.check) : process.env.FLEET_CHECK_JSON
  } });
  let closed = false; let sequence = 0; let closing: Promise<void> | undefined;
  const pending = new Map<number, { resolve: (value: string) => void; reject: (error: Error) => void }>();
  let readyResolve!: () => void; let readyReject!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const rejectAll = (error: Error) => { readyReject(error); for (const item of pending.values()) item.reject(error); pending.clear(); };
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true; signal.removeEventListener('abort', abort); rejectAll(new Error('Session closed'));
    closing = new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const timer = setTimeout(() => { child.kill(); }, 15000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      if (child.connected) child.send({ type: 'close' }, error => { if (error) child.kill(); }); else child.kill();
    });
    return closing;
  };
  const abort = () => { void close(); };
  child.on('message', (message: any) => {
    if (message.type === 'ready') readyResolve();
    else if (message.type === 'error') {
      const error = new Error(message.error);
      if (typeof message.id === 'number') { pending.get(message.id)?.reject(error); pending.delete(message.id); }
      else readyReject(error);
    } else if (message.type === 'result') { pending.get(message.id)?.resolve(message.result); pending.delete(message.id); }
  });
  child.on('error', error => rejectAll(error));
  child.on('exit', () => { closed = true; signal.removeEventListener('abort', abort); rejectAll(new Error('Worker process exited')); });
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) { await close(); throw new Error('Worker aborted'); }
  child.send({ type: 'open', provider });
  try { await ready; } catch (error) { await close(); throw error; }
  return { close, turn(prompt) {
    if (closed || signal.aborted) return Promise.reject(new Error('Session closed'));
    if (typeof prompt !== 'string' || Buffer.byteLength(prompt) > 65536) return Promise.reject(new Error('Prompt too large'));
    if (pending.size) return Promise.reject(new Error('Session already has a running turn'));
    const id = ++sequence;
    return new Promise<string>((resolve, reject) => { pending.set(id, { resolve, reject }); child.send({ type: 'turn', id, prompt }, error => { if (error) { pending.delete(id); reject(error); } }); });
  } };
}
export async function runWorker(provider: Provider, goal: string, signal: AbortSignal): Promise<string> {
  const session = await openSession(provider, signal);
  try { return await session.turn(goal); } finally { await session.close(); }
}


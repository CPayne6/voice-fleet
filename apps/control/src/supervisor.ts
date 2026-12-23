import { JobStore } from './jobs';
import { workspace } from './workspace';
import { openSession, pinnedImage, type Provider } from './runner';
import { setTimeout as delay } from 'node:timers/promises';

export type Mode = Provider | 'disabled';

export function workerMode(): Mode {
  const mode = process.env.FLEET_WORKER_MODE || 'disabled';
  if (mode === 'disabled' || mode === 'fixture') return mode;
  if ((mode === 'claude' || mode === 'codex') && pinnedImage(process.env.FLEET_WORKER_IMAGE)) return mode;
  throw Error('Select a supported worker and pin its container image by digest');
}

export async function runNext(store: JobStore, provider: Provider, notify: () => void,
  signal: AbortSignal, open = openSession) {
  if (signal.aborted) return;
  const job = await store.claim(660, provider);
  if (!job) return;
  notify();
  const deadline = AbortSignal.timeout(600_000);
  const stop = AbortSignal.any([signal, deadline]);
  const started = performance.now();
  let session: Awaited<ReturnType<typeof openSession>> | undefined;
  const fixture = provider === 'fixture';
  let repo: Awaited<ReturnType<typeof workspace>> | undefined;
  let retained = false;
  let check = 'skipped';
  const finish = async (outcome:'completed'|'failed',detail:string,through?:string) => {
    const saved = await store.finish(job.id, job.leaseId, outcome, detail.slice(0, 4000), {
      provider, outcome, elapsedMs:Math.round(performance.now()-started),
      changes:retained?'retained':'none',
      checks:fixture && outcome==='completed' ? ['Temporary file write and readback', ...(through !== '0' ? ['Same workspace follow-up'] : [])] : check === 'passed' ? ['Repository check passed'] : check === 'failed' ? ['Repository check failed'] : [],
    }, through);
    if (saved) notify();
    return saved;
  };
  try {
    stop.throwIfAborted();
    if (fixture && job.project != null) throw Error('Named projects require a coding worker');
    if (!fixture) repo = await workspace(job.id, job.leaseId, job.project);
    session = await open(provider,stop,repo?.bundle,repo?.settings);
    const turn = async (prompt:string) => {
      const result=await session!.turn(prompt);
      if (!fixture) {
        const parsed=JSON.parse(result) as {events?:unknown};
        if (parsed.events !== undefined) {
          if (!Array.isArray(parsed.events)) throw Error('Invalid worker events');
          if (await store.recordTurnEvents(job.id,job.leaseId,parsed.events)) notify();
        }
      }
      return result;
    };
    let detail = await turn(job.goal);
    let through = '0';
    if (fixture) await delay(2500, undefined, {signal:stop});
    while (!stop.aborted) {
      const instructions = await store.instructions(job.id,through);
      for (const instruction of instructions) {
        stop.throwIfAborted();
        detail = await turn(instruction.message);
        through = instruction.sequence;
      }
      stop.throwIfAborted();
      const saved = repo ? await repo.retain(detail) : {result:detail,retained:false,check:'skipped'};
      retained = saved.retained;
      check = saved.check;
      const finished = check === 'failed'
        ? await finish('failed','Repository check failed.',through)
        : await finish('completed',saved.result,through);
      if (finished) {
        if (repo && retained && check === 'passed' && process.env.FLEET_DRAFT_REPOS) {
          try {
            const url = await repo.publish(job.taskNumber).catch(()=>null);
            if (url !== undefined) {
              await store.recordPublication(job.id,url ?? undefined);
              notify();
            }
          } catch { console.error('Unable to record draft publication outcome'); }
        }
        return;
      }
      if (!(await store.instructions(job.id,through)).length) return;
    }
    stop.throwIfAborted();
  } catch {
    await finish('failed',deadline.aborted ? 'Worker timed out' : signal.aborted ? 'Worker stopped' : 'Worker execution failed');
  } finally {
    await session?.close();
    await repo?.cleanup();
  }
}

export function supervise(store: JobStore, mode: Mode, notify: () => void) {
  const shutdown = new AbortController();
  let active = false;
  let current: Promise<void> | undefined;
  let expiry: Promise<void> | undefined;
  async function tick() {
    if (active || shutdown.signal.aborted) return;
    active = true;
    try {

      if (mode !== 'disabled') await runNext(store, mode, notify, shutdown.signal);
    } catch {
      console.error('Worker queue unavailable. Retrying on next poll.');
    } finally {
      active = false;
    }
  }
  const expire = () => {
    if (expiry || shutdown.signal.aborted) return;
    expiry = store.failExpired().then(n => { if (n) notify(); })
      .catch(() => console.error('Worker lease expiry failed. Retrying on next poll.'))
      .finally(() => { expiry = undefined; });
  };
  expire();
  const expiryTimer = setInterval(expire, 5000);
  expiryTimer.unref();
  const timer = setInterval(() => { if (!active) current = tick(); }, mode === 'disabled' ? 30000 : 1000);
  if (mode === 'disabled') timer.unref();
  return async (drain = false) => {
    clearInterval(timer);
    clearInterval(expiryTimer);
    if (!drain) shutdown.abort();
    await Promise.all([current, expiry]);
  };
}

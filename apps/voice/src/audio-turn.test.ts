import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WakeGate } from '@fleet/core';
import { ManualTurn, Segmenter, speechQuietMs, transcribe, TurnTranscription } from './audio';
import { handleTranscript } from './commands';

const quiet = (length: number) => new Int16Array(length);
const voiced = (length: number, amplitude = 1200) => new Int16Array(length).fill(amplitude);

test('automatic quiet defaults to 500 ms and supports a bounded 300 ms opt-in', () => {
  assert.equal(speechQuietMs(undefined), 500);
  assert.equal(speechQuietMs('300'), 300);
  assert.equal(speechQuietMs('1500'), 1500);
  for (const value of ['', '299', '1501', '0', '300.5', 'abc']) assert.equal(speechQuietMs(value), 500);
  const defaults = new Segmenter();
  defaults.push(voiced(1600));
  assert.equal(defaults.push(quiet(7999)), null);
  assert.ok(defaults.push(quiet(1))?.length);
  const trial = new Segmenter(false, undefined, speechQuietMs('300'));
  trial.push(voiced(1600));
  assert.equal(trial.push(quiet(4799)), null);
  assert.ok(trial.push(quiet(1))?.length);
});

test('resumed syllables abort speculative inference and only the confirmed turn can reach a command', async () => {
  const calls: Array<{ signal: AbortSignal; finish: (value: string) => void }> = [];
  const transcription = new TurnTranscription((_audio, signal) => new Promise<string>(finish => calls.push({signal, finish})));
  const audio = new Segmenter(false, samples => transcription.preview(samples));
  const actions: string[] = [];
  const gate = new WakeGate();
  const accept = async (segment: Int16Array | null) => {
    if (!segment?.length) return;
    const command = gate.receive(await transcription.commit(segment)(), 'Fleet');
    if (command) await handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text:command})), {
      async status() { return ''; },
      async queue(_id, goal) { actions.push(goal); },
    });
  };

  await accept(audio.push(voiced(1600)));
  await accept(audio.push(quiet(6000)));
  assert.equal(calls.length, 1);
  await accept(audio.push(voiced(320, 550)));
  assert.equal(calls[0].signal.aborted, true);
  // Even a backend that completes the aborted request cannot dispatch its prefix.
  calls[0].finish('Fleet queue job first half');
  assert.deepEqual(actions, []);
  await accept(audio.push(quiet(2400)));
  assert.equal(calls.length, 2);
  calls[1].finish('Fleet queue job full goal');
  assert.deepEqual(actions, []);
  await accept(audio.push(quiet(5599)));
  assert.deepEqual(actions, []);
  await accept(audio.push(quiet(1)));
  assert.deepEqual(actions, ['full goal']);
  assert.equal(calls.length, 2);
  transcription.close();
});

test('automatic overflow discards the whole turn and all suffixes until continuous quiet', () => {
  const preview: boolean[] = [];
  const audio = new Segmenter(false, samples => preview.push(samples !== null));
  assert.equal(audio.push(voiced(156800)), null);
  assert.equal(audio.push(quiet(2400)), null);
  assert.deepEqual(preview, [true]);
  assert.equal(audio.push(voiced(1600, 1300)), null);
  assert.deepEqual(preview, [true, false]);
  assert.equal(audio.commit(), null);
  assert.equal(audio.push(quiet(7999)), null);
  assert.equal(audio.push(voiced(320, 1400)), null);
  assert.equal(audio.push(quiet(7999)), null);
  assert.equal(audio.push(quiet(1))?.length, 0);
  assert.equal(audio.push(quiet(8000)), null);
  assert.equal(audio.commit(), null);

  assert.equal(audio.push(voiced(1600, 1700)), null);
  const fresh = audio.push(quiet(8000));
  assert.ok(fresh?.length);
  assert.deepEqual([...new Set(fresh)], [0, 1700]);
});

test('a failed preview falls back to the complete turn and teardown aborts pending inference', async () => {
  const preview = voiced(1600);
  const final = voiced(3200);
  const audio: Int16Array[] = [];
  const transcription = new TurnTranscription(async samples => {
    audio.push(samples);
    if (samples === preview) throw Error('transient preview failure');
    return 'complete';
  });
  transcription.preview(preview);
  assert.equal(await transcription.commit(final)(), 'complete');
  assert.deepEqual(audio, [preview, final]);

  let pendingSignal: AbortSignal | undefined;
  const pending = new TurnTranscription((_samples, signal) => {
    pendingSignal = signal;
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true}));
  });
  pending.preview(preview);
  const inFlight = pending.commit(final)();
  pending.close();
  assert.equal(pendingSignal?.aborted, true);
  await assert.rejects(inFlight, {name:'AbortError'});
});

test('local transcription passes caller cancellation through to its WAV request', async () => {
  const controller = new AbortController();
  const request = transcribe(voiced(320), async (_url, options) => {
    const signal = options!.signal!;
    const stopped = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {once:true});
    });
    controller.abort();
    return await stopped;
  }, 1000, controller.signal);
  await assert.rejects(request, {name:'AbortError'});
});

test('live manual turns hold long pauses and every Send number consumes at most one buffer', () => {
  const turn = new ManualTurn();
  turn.push(voiced(320, 1000));
  turn.push(quiet(16000 * 8));
  turn.push(voiced(320, 1100));
  const first = turn.commit(1);
  assert.ok(first);
  assert.equal(first.length, 16000 + 640 + 16000 * 8);
  assert.deepEqual([...new Set(first)], [0, 1000, 1100]);

  turn.push(voiced(320, 1500));
  assert.equal(turn.commit(1), null);
  const second = turn.commit(2);
  assert.ok(second);
  assert.deepEqual([...new Set(second)], [0, 1500]);
  assert.equal(turn.commit(2), null);
});

test('manual overflow, reconnect and close release no old audio', () => {
  const turn = new ManualTurn();
  turn.push(voiced(16000 * 61));
  turn.push(quiet(16000 * 2));
  const discarded = turn.commit(1);
  assert.equal(discarded?.length, 0);
  assert.equal(turn.commit(1), null);

  const oldSignal = turn.signal;
  turn.push(voiced(320, 1000));
  turn.reset();
  assert.equal(oldSignal.aborted, true);
  turn.push(voiced(320, 1500));
  assert.equal(turn.commit(1), null);
  assert.deepEqual([...new Set(turn.commit(2)!)], [0, 1500]);

  const currentSignal = turn.signal;
  turn.push(voiced(320, 1600));
  turn.close();
  assert.equal(currentSignal.aborted, true);
  turn.push(voiced(320, 1800));
  assert.equal(turn.commit(3), null);
});
test('only the current authorized phone can reset buffered audio on explicit interruption',async()=>{
 const {resetForInterruption}=await import('./index.js');const turn=new ManualTurn();turn.push(voiced(320));const signal=turn.signal;
 assert.equal(resetForInterruption('phone-a',false,()=>true,()=>turn.reset()),false);
 assert.equal(resetForInterruption('phone-a',true,()=>false,()=>turn.reset()),false);
 assert.equal(resetForInterruption('agent',true,()=>true,()=>turn.reset()),false);
 assert.equal(signal.aborted,false);
 assert.equal(resetForInterruption('phone-a',true,()=>true,()=>turn.reset()),true);assert.equal(signal.aborted,true);
 assert.equal(turn.commit(1),null);turn.push(voiced(320,1700));assert.deepEqual([...new Set(turn.commit(2)!)],[0,1700]);
});

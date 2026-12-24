import test from 'node:test';
import assert from 'node:assert/strict';
import { handleTranscript } from './commands';
import { Segmenter } from './audio';
import { taskStatus } from '@fleet/core';

test('spoken stop clears playback without speaking a new response or changing jobs', async () => {
  const calls:string[] = [];
  const payload = new TextEncoder().encode(JSON.stringify({type:'transcript', text:'Stop speaking.'}));
  const reply = await handleTranscript(payload, {
    async status(){ calls.push('status'); return ''; },
    async queue(){ calls.push('queue'); }
  }, async()=>{calls.push('interrupt');});
  assert.equal(reply,null);
  assert.deepEqual(calls,['interrupt']);
});

test('task progress questions select a stable number without sending an instruction', async () => {
  const jobs = [{taskNumber:42,status:'waiting'},{taskNumber:1,status:'running'}];
  const calls: Array<number | undefined> = [];
  const ask = (text:string) => handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text})), {
    async status(task) { calls.push(task); return task === undefined ? 'All tasks' : taskStatus(task,jobs); },
    async queue() { calls.push(-1); },
    async steer() { calls.push(-1); return false; }
  });
  assert.equal(await ask('How is task forty-two doing?'),'Task 42 needs approval.');
  assert.equal(await ask('Check status on task one.'),'Task 1 is running.');
  assert.equal(await ask('Status of task 27'),'I could not find task 27.');
  assert.equal(await ask('Check status'),'All tasks');
  for (const phrase of ['check task zero','status of task one or two','check task 1 approve','check task 9007199254740992']) await ask(phrase);
  assert.deepEqual(calls,[42,1,27,undefined]);
});

test('early transcription cannot commit a partial turn and is invalidated by continued speech', () => {
  const calls: boolean[] = [];
  const audio = new Segmenter(false, pcm => calls.push(pcm !== null));
  const word = new Int16Array(6000).fill(1200);
  audio.push(word);
  assert.equal(audio.push(new Int16Array(3200)),null);
  assert.deepEqual(calls,[true]);
  assert.equal(audio.push(word),null);
  assert.deepEqual(calls,[true,false]);
  assert.equal(audio.push(new Int16Array(3000)),null);
  assert.equal(audio.push(new Int16Array(5000))?.length,26400);
  assert.deepEqual(calls,[true,false,true]);
  const manual = new Segmenter(true,()=>assert.fail('manual mode started early'));
  manual.push(word);
  assert.equal(manual.push(new Int16Array(9000)),null);
});

test('retains the quiet consonant before a loud wake phrase without replaying it on the next turn', () => {
  const audio = new Segmenter(true);
  audio.push(new Int16Array(320).fill(120));
  audio.push(new Int16Array(320).fill(1500));
  assert.equal(audio.commit()![15999],120);
  audio.push(new Int16Array(320).fill(1500));
  assert.equal(audio.commit()![3199],0);
});

test('tap-only mode holds a five-second pause and discards overlong turns', () => {
  const audio = new Segmenter(true);
  const speech = new Int16Array(16000).fill(900);
  assert.equal(audio.push(speech),null);
  assert.equal(audio.push(new Int16Array(80000)),null);
  assert.equal(audio.push(speech),null);
  assert.equal(audio.commit()?.length,128000);
  for (let i=0;i<61;i++) assert.equal(audio.push(speech),null);
  assert.equal(audio.commit()?.length,0);
  assert.equal(audio.commit(),null);
});

test('room routes numbered corrections and digest controls, without authorizing destructive actions', async () => {
  const approval = new TextEncoder().encode(JSON.stringify({type:'transcript',text:'queue job delete repository'}));
  assert.equal(await handleTranscript(approval,{async status(){return '';},async queue(){return null;}}),null);
  const call = (text: string) => handleTranscript(new TextEncoder().encode(JSON.stringify({ type:'transcript',text })), {
    async status(){ return ''; },
    async queue(){ return 'Task 4 needs approval.'; },
    async steer(_,message,id){ return message==='check tests' && (id===2 || id===42); },
    updates(mode){ return mode; }
  });
  assert.equal(await call('tell task 2 check tests'),'Instruction sent to task 2.');
  assert.equal(await call('Tell task forty two, check tests'),'Instruction sent to task 42.');
  assert.equal(await call('Tell task forty-three, check tests'),'Check the active task number.');
  assert.equal(await call('what finished?'),'digest');
  assert.equal(await call('snooze updates'),'snooze');
  assert.equal(await call('queue job delete repository'),'Task 4 needs approval.');
  assert.match((await call('approve task 4'))!,/not supported/);
});

test('handles explicit transcript commands without forwarding credentials', async () => {
  const calls: string[] = [];
  const control = { async status() { return '2 jobs'; }, async queue(_id: string, goal: string) { calls.push(goal); } };
  const data = (text: string) => new TextEncoder().encode(JSON.stringify({ type: 'transcript', text }));
  assert.equal(await handleTranscript(data('check status'), control), '2 jobs');
  assert.equal(await handleTranscript(data('queue job Fix Login'), control), 'Job queued.');
  assert.deepEqual(calls, ['Fix Login']);
  assert.match((await handleTranscript(data('approve'), control))!, /not supported/);
  assert.equal(await handleTranscript(new TextEncoder().encode('bad json'), control), null);
  assert.equal(await handleTranscript(new TextEncoder().encode('{"type":"other","text":"check status"}'), control), null);
});

test('segments bounded audio and sends a WAV to local transcription', async () => {
  const { Segmenter, transcribe } = await import('./audio.js');
  const segmenter = new Segmenter();
  assert.equal(segmenter.push(new Int16Array(320)), null);
  assert.equal(segmenter.commit(), null);
  segmenter.push(new Int16Array(640).fill(1800));
  assert.equal(segmenter.commit()?.length,3840);
  assert.equal(segmenter.commit(),null);
  assert.equal(segmenter.push(new Int16Array(320).fill(2000)), null);
  const segment = segmenter.push(new Int16Array(8000));
  assert.ok(segment);
  const mock: typeof fetch = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8080/inference');
    const file = (options!.body as FormData).get('file') as Blob;
    const bytes = new Uint8Array(await file.arrayBuffer());
    assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'RIFF');
    return new Response(JSON.stringify({ text: 'Fleet check status' }), { status: 200 });
  };
  assert.equal(await transcribe(segment, mock), 'Fleet check status');
});

test('digest packet is authorized and returns the spoken digest to the sender', async () => {
  const { dataUpdate } = await import('./index.js');
  const control = { async status() { return ''; }, async queue() {}, updates(mode: 'digest'|'live'|'batch'|'snooze') { return `spoken ${mode}`; } };
  const payload = new TextEncoder().encode('digest');
  const authorized = (id: string) => id === 'phone-owner';
  const result = await dataUpdate(payload, 'phone-owner', authorized, control);
  const spoken = await handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text:'what finished'})), control);
  assert.deepEqual(result, { identity: 'phone-owner', text: spoken });
  assert.equal(await dataUpdate(payload, 'phone-other', authorized, control), null);
  assert.equal(await dataUpdate(payload, 'agent', () => true, control), null);
  assert.equal(await dataUpdate(new TextEncoder().encode('digests'), 'phone-owner', authorized, control), null);
});

test('local readiness coalesces probes, permits fixture mode, and fails closed', async () => {
  const { readinessProbe } = await import('./index.js');
  let calls = 0;
  let resolve!: () => void;
  const check = readinessProbe(true, () => { calls++; return new Promise<void>(done => { resolve = done; }); });
  const first = check(); const second = check();
  assert.equal(calls, 1);
  resolve();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(await check(), true);
  assert.equal(calls, 1);
  let failures = 0;
  const offline = readinessProbe(true, async () => { failures++; throw Error('offline'); });
  assert.equal(await offline(), false);
  assert.equal(await offline(), false);
  assert.equal(failures, 1);
  assert.equal(await readinessProbe(false, async () => { throw Error('must not probe'); })(), true);
});

test('delayed voice replies require current authorized participant', async () => {
  const { replyIfCurrent } = await import('./index.js');
  let sent = 0;
  await replyIfCurrent('phone-a', () => false, () => true, async () => { sent++; });
  await replyIfCurrent('phone-a', () => true, () => false, async () => { sent++; });
  assert.equal(sent, 0);
  await replyIfCurrent('phone-a', () => true, () => true, async () => { sent++; });
  assert.equal(sent, 1);
});

test('readiness uses silent WAV and short local-only timeout', async () => {
  const { transcribe } = await import('./audio.js');
  const mock: typeof fetch = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8080/inference');
    assert.ok(options?.signal);
    const bytes = new Uint8Array(await ((options!.body as FormData).get('file') as Blob).arrayBuffer());
    assert.equal(bytes.length, 32044);
    assert.ok(bytes.slice(44).every(value => value === 0));
    return new Response('{"text":""}', { status: 200 });
  };
  assert.equal(await transcribe(new Int16Array(16000), mock, 5000), '');
});

test('project discovery calls only the read-only project transport', async () => {
  let queued = 0;
  const control = { async status() { return ''; }, async queue() { queued++; }, async projects() { return 'Named projects: atlas.'; } };
  const payload = new TextEncoder().encode(JSON.stringify({type:'transcript',text:'list projects'}));
  assert.equal(await handleTranscript(payload, control), 'Named projects: atlas.');
  assert.equal(queued, 0);
  assert.equal(await handleTranscript(payload, { async status() { return ''; }, async queue() {} }), 'Project list unavailable.');
});

test('project steering forwards explicit project selector and preserves response', async () => {
  const sent: unknown[] = [];
  const payload = new TextEncoder().encode(JSON.stringify({type:'transcript',text:'tell project atlas to fix login'}));
  const reply = await handleTranscript(payload, {
    async status(){ return ''; }, async queue(){ throw Error('must not queue'); },
    async steer(_id,message,task,project) { sent.push({message,task,project}); return 'Instruction sent to task 4 for project atlas.'; }
  });
  assert.equal(reply,'Instruction sent to task 4 for project atlas.');
  assert.deepEqual(sent,[{message:'fix login',task:undefined,project:'atlas'}]);
});

test('conflicting project steering provides guidance without invoking the control service', async () => {
  let calls=0;
  const control = { async status(){calls++; return '';}, async queue(){calls++;}, async steer(){calls++; return true;} };
  for (const text of ['tell the agent fix login on project atlas','tell task one fix login for project atlas']) {
    const reply = await handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text})), control);
    assert.equal(reply, 'Choose a task number or say tell project and its name.');
  }
  assert.equal(calls,0);
});

test('readiness survives only a same-participant authorized reconnect and rejects stale probes', async()=>{
  const {PhoneReadiness}=await import('./index.js');
  const first={},replacement={},participants=new Map<string,object>([['phone-a',first]]),enabled=new Set(['phone-a']);
  const changes:Array<[string,boolean]>=[];
  const ready=new PhoneReadiness(identity=>participants.get(identity),identity=>enabled.has(identity),(identity,value)=>changes.push([identity,value]));
  const initial=ready.probe('phone-a',first);initial();assert.deepEqual(changes,[['phone-a',true]]);
  const stale=ready.probe('phone-a',first);ready.reconnectingNow();stale();assert.deepEqual(changes.at(-1),['phone-a',false]);ready.reconnected();assert.deepEqual(changes.at(-1),['phone-a',true]);
  const before=changes.length;stale();assert.equal(changes.length,before);
  ready.reconnectingNow();participants.set('phone-a',replacement);ready.reconnected();assert.deepEqual(changes.at(-1),['phone-a',false]);
  ready.probe('phone-a',replacement)();ready.reconnectingNow();enabled.clear();ready.reconnected();assert.deepEqual(changes.at(-1),['phone-a',false]);
});

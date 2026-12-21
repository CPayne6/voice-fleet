import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceRoom } from './voice-room';
import type { JobStore } from './jobs';

test('only active approval requests are spoken once, using safe operation categories', async () => {
  const jobs = [{id:'a',taskNumber:7,status:'waiting'}];
  const active = {id:'first',jobId:'a',operation:'Delete or drop a database',decision:null,expiresAt:'later'};
  let pending = [active];
  const voice = new VoiceRoom({list:async()=>jobs} as unknown as JobStore,()=>{},false,{pending:async()=>pending});
  voice['sessions'].set('phone-a',Date.now()+60000);
  const sent:string[] = [];
  const remoteParticipants = new Map([['phone-a',{identity:'phone-a'}]]);
  const localParticipant = {publishData:async (data:Uint8Array)=>{sent.push(JSON.parse(new TextDecoder().decode(data)).text);}};
  const poll = () => voice['announceChanges']({remoteParticipants,localParticipant} as unknown as Parameters<VoiceRoom['announceChanges']>[0]);
  await poll();
  await poll();
  pending = [];
  await poll();
  pending = [{...active,id:'second',operation:'private arbitrary text'}];
  await poll();
  assert.deepEqual(sent,[
    'Task 7 needs approval for database deletion. Review it on your phone.',
    'Task 7 needs approval. Review it on your phone.'
  ]);
});

test('failure speech reports a retained patch and failed check without reading raw details', async () => {
  const voice = new VoiceRoom({
    list: async()=>[{id:'a',taskNumber:5,status:'failed'}],
    history: async()=>[{detail:'private log', evidence:{provider:'codex',outcome:'failed',changes:'retained',checks:['Repository check failed']}}]
  } as unknown as JobStore, ()=>{});
  voice['sessions'].set('phone-a',Date.now()+60000);
  const sent:string[] = [];
  const remoteParticipants = new Map([['phone-a',{identity:'phone-a'}]]);
  const localParticipant = {publishData:async (data:Uint8Array)=>{sent.push(JSON.parse(new TextDecoder().decode(data)).text);}};
  await voice['announceChanges']({remoteParticipants,localParticipant} as unknown as Parameters<VoiceRoom['announceChanges']>[0]);
  assert.deepEqual(sent,['Task 5 failed its repository check. Changes saved.']);
});

test('missed completion and approval survive phone absence and rejected publication', async () => {
  const jobs = [{id:'a', taskNumber:1, status:'running'}, {id:'b', taskNumber:2, status:'queued'}];
  const voice = new VoiceRoom({list:async()=>jobs,history:async()=>[]} as unknown as JobStore, ()=>{});
  voice['sessions'].set('phone-a',Date.now()+60000);
  voice['sessions'].set('phone-b',Date.now()+60000);
  const remoteParticipants = new Map([['phone-a',{identity:'phone-a'}]]);
  const sent:string[] = [];
  let fail = true;
  const localParticipant = {publishData:async (data: Uint8Array, options: {destination_identities:string[]}) => {
    if (JSON.parse(new TextDecoder().decode(data)).type === 'started') return;
    if (fail) { fail = false; throw Error('connection lost'); }
    assert.deepEqual(options.destination_identities,['phone-b']);
    sent.push(JSON.parse(new TextDecoder().decode(data)).text);
  }};
  const poll = () => voice['announceChanges']({remoteParticipants,localParticipant} as unknown as Parameters<VoiceRoom['announceChanges']>[0]);
  await poll();
  remoteParticipants.clear();
  voice['sessions'].set('phone-a',Date.now()-1);
  remoteParticipants.set('phone-a',{identity:'phone-a'});
  remoteParticipants.set('phone-unknown',{identity:'phone-unknown'});
  jobs[0].status = 'completed';
  jobs[1].status = 'waiting';
  await poll();
  assert.equal(sent.length,0);
  remoteParticipants.set('phone-b',{identity:'phone-b'});
  await poll();
  assert.equal(sent.length,1);
  assert.match(sent[0],/Task 2/);
  await poll();
  await poll();
  assert.equal(sent.length,2);
  assert.match(sent[1],/Task 1/);
});

test('one start cue per observed task, quiet modes suppress it, completion is proactive', async () => {
  const job={id:'a',taskNumber:3,status:'running'};
  const voice=new VoiceRoom({list:async()=>[job],history:async()=>[]} as unknown as JobStore,()=>{});
  voice['sessions'].set('phone',Date.now()+60000);
  const packets:Array<{type:string;proactive?:boolean}>=[];
  const room={remoteParticipants:new Map([['phone',{identity:'phone'}]]),localParticipant:{
    async publishData(bytes:Uint8Array){packets.push(JSON.parse(new TextDecoder().decode(bytes)));}
  }};
  const poll=()=>voice['announceChanges'](room as unknown as Parameters<VoiceRoom['announceChanges']>[0]);
  await poll(); await poll();
  job.status='completed'; await poll();
  voice['updates'].mode='digest';
  job.id='b'; job.status='running'; await poll();
  voice['updates'].mode='live'; voice['updates'].snooze();
  job.id='c'; await poll();
  assert.deepEqual(packets.map(p=>p.type),['started','response']);
  assert.equal(packets[1].proactive,true);
});

test('project steering requires one allowlisted active job and never falls back', async () => {
  const { steerVoice } = await import('./voice-room.js');
  const previous = process.env.FLEET_PROJECTS;
  process.env.FLEET_PROJECTS = 'atlas,web';
  try {
    const calls: string[] = [];
    let active = [
      {id:'a',taskNumber:1,status:'running',project:'atlas'},
      {id:'b',taskNumber:2,status:'queued',project:'web'}
    ];
    const jobs = {list:async()=>active, steer:async(id:string)=>{calls.push(id);}} as unknown as Pick<JobStore,'list'|'steer'>;
    let notified=0;
    const steer = (project:string) => steerVoice(jobs,()=>{notified++;},'request','fix login',undefined,project);
    assert.equal(await steer('missing'),'Unknown project. No instruction sent.');
    assert.equal(await steer('atlas'),'Instruction sent to task 1 for project atlas.');
    active.push({id:'c',taskNumber:3,status:'queued',project:'atlas'});
    assert.equal(await steer('atlas'),'Project atlas has 2 active tasks: 1, 3. Repeat the instruction with a task number.');
    active.push(...[4,5,6,7,8].map(taskNumber=>({id:String(taskNumber),taskNumber,status:'running',project:'atlas'})));
    assert.equal(await steer('atlas'),'Project atlas has 7 active tasks: 1, 3, 4, 5, 6, and others. Repeat the instruction with a task number.');
    active = active.filter(job=>job.project !== 'atlas');
    assert.equal(await steer('atlas'),'No active task for project atlas. No instruction sent.');
    assert.deepEqual(calls,['a']);
    assert.equal(notified,1);
  } finally { if (previous === undefined) delete process.env.FLEET_PROJECTS; else process.env.FLEET_PROJECTS = previous; }
});

test('voice status labels only allowlisted projects and bounds output', async () => {
  const { activeStatus } = await import('./voice-room.js');
  const previous = process.env.FLEET_PROJECTS;
  process.env.FLEET_PROJECTS = 'atlas,web';
  try {
    const jobs = [
      {taskNumber:1,status:'running',project:'atlas'},
      {taskNumber:2,status:'queued',project:null},
      {taskNumber:3,status:'waiting',project:'private/path'},
      {taskNumber:4,status:'running',project:'web'},
      {taskNumber:5,status:'queued',project:'unknown'},
      {taskNumber:6,status:'running',project:'atlas'},
      {taskNumber:7,status:'completed',project:'atlas'}
    ];
    const result=activeStatus(jobs)!;
    assert.match(result,/Task 1 for project atlas is running/);
    assert.match(result,/Task 2 for default project is queued/);
    assert.match(result,/Task 3 for project unavailable is waiting/);
    assert.match(result,/Task 4 for project web is running/);
    assert.match(result,/There are 6 active tasks in total/);
    assert.doesNotMatch(result,/private|unknown|Task 6|Task 7/);
    assert.equal(activeStatus([{taskNumber:8,status:'completed',project:null}]),null);
  } finally { if (previous === undefined) delete process.env.FLEET_PROJECTS; else process.env.FLEET_PROJECTS = previous; }
});

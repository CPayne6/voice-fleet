import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceRoom } from './voice-room';
import { PGlite } from '@electric-sql/pglite';
import { ApprovalStore } from './approvals';
import { migrate } from './database';
import { JobStore } from './jobs';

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

test('named sessions use durable identity, exact task routing and the existing approval gate', async () => {
  const previous = process.env.FLEET_PROJECTS;
  process.env.FLEET_PROJECTS = 'atlas,web';
  const db = new PGlite();
  try {
    await migrate(sql => db.exec(sql));
    const jobs = new JobStore(db);
    const approvals = new ApprovalStore(db);
    let changes = 0;
    const voice = new VoiceRoom(jobs, () => { changes++; }, true, approvals);
    const unrelated = await jobs.create('other-task', 'check an unrelated task', 'atlas');
    await jobs.claim(60, 'fixture');

    assert.equal(await voice['startNamedSession']('bad', 'login', 'review the form', 'missing'), 'Unknown project. No session started.');
    assert.equal((await jobs.listSessions()).length, 0);
    assert.match(await voice['startNamedSession']('login', 'login', 'review the form', 'atlas'), /Session 1, login for project atlas\. Task 2 queued/);
    const [login] = await jobs.listSessions();
    assert.equal(login.sessionNumber, 1);
    assert.notEqual(login.sessionNumber, login.taskNumber);
    assert.equal(await voice['startNamedSession']('duplicate', 'login', 'review another form', 'web'), 'That session name is already in use. Choose a new name.');
    assert.match(await voice['listNamedSessions'](), /Session 1, login for project atlas\. Task 2 is queued/);
    assert.equal(await voice['checkNamedSession']({name:'log'}), 'No session matches that name or number.');
    assert.match(await voice['checkNamedSession']({sessionNumber:1}), /Session 1, login for project atlas\. Task 2 is queued/);

    assert.match(await voice['steerNamedSession']('missing', {sessionNumber:2}, 'check the layout'), /No session matches/);
    assert.match(await voice['steerNamedSession']('steer', {sessionNumber:1}, 'check the layout'), /Instruction queued for task 2/);
    assert.deepEqual(await jobs.instructions(unrelated.id, '0'), []);
    const target = (await jobs.list()).find(job => job.taskNumber === login.taskNumber)!;
    assert.deepEqual((await jobs.instructions(target.id, '0')).map(item => item.message), ['check the layout']);
    assert.match(await voice['steerNamedSession']('destructive', {name:'login'}, 'delete the repository'), /could not be queued/);
    assert.equal((await jobs.instructions(target.id, '0')).length, 1);
    assert.equal(changes, 2);

    const claim = await jobs.claim(60, 'fixture');
    assert.equal(claim?.id, target.id);
    assert.ok(await jobs.finish(claim!.id, claim!.leaseId, 'completed', 'finished test task'));
    assert.match(await voice['checkNamedSession']({name:'login'}), /Task 2 finished/);
    assert.match(await voice['steerNamedSession']('late', {name:'login'}, 'check again'), /no queued or running task/);
    assert.equal((await jobs.instructions(target.id, '0')).length, 1);
    assert.equal((await jobs.listSessions()).length, 1);

    assert.match(await voice['startNamedSession']('waiting', 'cleanup', 'delete the repository', 'web'), /Session \d+, cleanup for project web\. Task \d+ needs approval/);
    assert.match(await voice['checkNamedSession']({name:'cleanup'}), /needs approval for repository deletion/);
    assert.match(await voice['steerNamedSession']('pending', {name:'cleanup'}, 'continue'), /no queued or running task/);
    assert.equal((await approvals.pending()).length, 1);
    process.env.FLEET_PROJECTS = 'atlas';
    assert.doesNotMatch(await voice['listNamedSessions'](), /cleanup|web/);
    assert.equal(await voice['checkNamedSession']({name:'cleanup'}), 'No session matches that name or number.');
  } finally {
    await db.close();
    if (previous === undefined) delete process.env.FLEET_PROJECTS;
    else process.env.FLEET_PROJECTS = previous;
  }
});
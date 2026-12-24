import test from 'node:test';
import assert from 'node:assert/strict';
import {WakeGate} from '@fleet/core';
import {ManualCommand} from './manual-command';
import {ManualTurn} from './audio';
import {handleTranscript} from './commands';

const packet=(text:string)=>new TextEncoder().encode(JSON.stringify({type:'transcript',text}));
test('only explicit Send allows natural read-only commands without a wake phrase',async()=>{
 const gate=new WakeGate(),repair=new ManualCommand(),calls:string[]=[];
 const run=async(text:string)=>{const result=repair.resolve(text,gate,'Fleet');if('reply'in result)return result.reply;return handleTranscript(packet(result.command),{status:async()=>{calls.push('status');return 'status';},updates:mode=>{calls.push(mode);return mode;},queue:async()=>{calls.push('queue');}},async()=>{calls.push('stop');});};
 assert.equal(await run('Status?'),'status');assert.equal(await run('check the status.'),'status');assert.equal(await run('what finished?'),'digest');assert.equal(await run('stop'),null);
 assert.match((await run('queue job update the form'))!,/wake phrase first/);assert.deepEqual(calls,['status','status','digest','stop']);
 assert.equal(await run('Fleet, Fleet, queue job update the form'),'Job queued.');assert.deepEqual(calls,['status','status','digest','stop','queue']);
 assert.match((await run('approve task 1'))!,/not supported/);assert.equal(calls.length,5);
});
test('no input, uncertain, ambiguous and unsupported turns receive bounded specific repairs',()=>{
 const gate=new WakeGate(),repair=new ManualCommand();
 assert.match((repair.resolve('',gate,'Fleet') as {reply:string}).reply,/didn't hear/i);
 assert.match((repair.resolve('[BLANK_AUDIO]',gate,'Fleet') as {reply:string}).reply,/microphone/i);
 assert.match((repair.resolve('unintelligible noise',gate,'Fleet') as {reply:string}).reply,/repeat/i);
 assert.match((repair.resolve('more unknown words',gate,'Fleet') as {reply:string}).reply,/check status/i);
 assert.match((repair.resolve('check task one or two',gate,'Fleet') as {reply:string}).reply,/choose one/i);
 assert.match((repair.resolve('Fleet approve task one',gate,'Fleet') as {reply:string}).reply,/not supported/i);
 assert.match((repair.resolve('Fleet approve task one',gate,'Fleet') as {reply:string}).reply,/dashboard/i);
 assert.deepEqual(repair.resolve('Fleet',gate,'Fleet'),{reply:'Listening.'});
 repair.resolve('',gate,'Fleet');assert.match((repair.resolve('queue job test',gate,'Fleet') as {reply:string}).reply,/wake phrase first/);
});
test('manual capture preserves quiet beginnings, short speech and pauses without replaying duplicates',()=>{
 const turn=new ManualTurn();turn.push(new Int16Array(8000).fill(80));turn.push(new Int16Array(80).fill(200));turn.push(new Int16Array(16000*3));turn.push(new Int16Array(160).fill(200));
 const samples=turn.commit(1)!;assert.ok(samples.includes(80));assert.ok(samples.includes(200));assert.ok(samples.length>=16000*3);assert.equal(turn.commit(1),null);assert.equal(turn.lastResult,'duplicate');
 const silent=new ManualTurn();silent.push(new Int16Array(8000));assert.equal(silent.commit(1),null);assert.equal(silent.lastResult,'empty');
});

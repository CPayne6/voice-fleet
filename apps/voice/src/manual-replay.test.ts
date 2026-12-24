import test from 'node:test';
import assert from 'node:assert/strict';
import {WakeGate} from '@fleet/core';
import {ManualCommand} from './manual-command';
import {handleTranscript,type ControlTransport} from './commands';

// Timings are simulated transcript arrival times, not acoustic recordings or latency measurements.
test('timed manual transcript sequence keeps noisy and ambiguous turns from dispatch',async t=>{
 let now=10_000;t.mock.method(Date,'now',()=>now);const gate=new WakeGate(),repair=new ManualCommand(),calls:string[]=[];
 const control:ControlTransport={status:async()=>{calls.push('status');return 'status';},updates:mode=>{calls.push(mode);return mode;},queue:async()=>{calls.push('queue');},connectorSessionStatus:async(connector,name)=>{calls.push(connector+':'+name);return 'session';}};
 const run=async(at:number,text:string)=>{now=at;const result=repair.resolve(text,gate,'Fleet');if('reply'in result)return result.reply;return await handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text:result.command})),control,async()=>{calls.push('interrupt');});};
 const cases:Array<[number,string,string|null]>=[
  [10_000,'[BLANK_AUDIO]',"I didn't hear anything. Please try again."],
  [12_000,'[noise and coughing]',"I didn't catch that. Please repeat."],
  [14_000,'Could you check the status, please?','status'],
  [16_000,"What's finished?",'digest'],
  [18_000,'Please stop talking.',null],
  [20_000,"How's session atlas on paired doing?",'session'],
  [22_000,'how is session atlas or beta on paired','Please choose one session or task and repeat.'],
  [24_000,'Could you queue job update the form?',"I didn't catch that. Please repeat."],
  [26_000,'Fleet, Fleet, queue job update the form','Job queued.'],
  [28_000,'Fleet','Listening.'],
  [36_001,'queue job update the form','For changes, say your wake phrase first, then repeat your request.'],
 ];
 for(const [at,text,expected] of cases)assert.equal(await run(at,text),expected);
 assert.deepEqual(calls,['status','digest','interrupt','paired:atlas','queue']);
});

test('polite read-only session phrases require one exact name and connector',()=>{
 const repair=new ManualCommand(),gate=new WakeGate();
 for(const text of ["What is the status of session atlas on paired?",'Please, how is session atlas on paired doing?']){
  const input=text.replace(/^Please, /,'Please ');assert.deepEqual(repair.resolve(input,gate,'Fleet'),{command:'check session atlas on paired'});
 }
 for(const text of ['how is session atlas or beta on paired','how is session atlas on paired and cloud','what is the status of session atlas on']){
  assert.ok('reply'in repair.resolve(text,gate,'Fleet'));
 }
});

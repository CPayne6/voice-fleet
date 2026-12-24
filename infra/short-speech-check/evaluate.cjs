'use strict';
// Opt-in local evaluation of explicitly generated fixtures. No audio, transcript or result is written to disk.
const {readFileSync,statSync}=require('node:fs');const {join,resolve}=require('node:path');
const {WakeGate,parseCommand}=require('../../packages/fleet/dist/commands');
const {ManualCommand}=require('../../apps/voice/dist/manual-command');
const {transcribe}=require('../../apps/voice/dist/audio');
const RATE=16000;
function decode(file){const stat=statSync(file);if(!stat.isFile()||stat.size<3200||stat.size>1_000_000||stat.size%2)throw Error('Invalid synthetic fixture');const bytes=readFileSync(file),out=new Int16Array(bytes.length/2);for(let i=0;i<out.length;i++)out[i]=bytes.readInt16LE(i*2);return out;}
function concat(...items){const result=new Int16Array(items.reduce((n,x)=>n+x.length,0));let offset=0;for(const item of items){result.set(item,offset);offset+=item.length;}return result;}
function quiet(input){return Int16Array.from(input,x=>Math.round(x*0.35));}
function lowNoise(input,bed){if(!bed.length)throw Error('Missing noise bed');return Int16Array.from(input,(x,i)=>Math.max(-32768,Math.min(32767,x+bed[i%bed.length]*20)));}
function longPause(input){let best=Math.floor(input.length/2),score=Infinity;for(let at=Math.floor(input.length*.30);at<Math.floor(input.length*.70);at+=160){let energy=0;for(let i=at;i<Math.min(at+160,input.length);i++)energy+=input[i]*input[i];if(energy<score){score=energy;best=at;}}return concat(input.subarray(0,best),new Int16Array(RATE*1.5),input.subarray(best));}
function padded(input){return concat(new Int16Array(4800),input,new Int16Array(4800));}
const norm=text=>text.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
function classify(text,after){const gate=new WakeGate();let command;if(after){const result=new ManualCommand().resolve(text,gate,'Fleet');command='command'in result?result.command:null;}else command=gate.receive(text,'Fleet');if(!command)return null;const parsed=parseCommand(command);return parsed.kind==='unknown'?null:parsed;}
function routeMatch(parsed,expected){if(expected==='none')return parsed===null;if(expected==='status')return parsed?.kind==='status'&&parsed.task===undefined;return parsed?.kind==='steer'&&parsed.task===1&&norm(parsed.message)==='check the second case';}
async function evaluate(dir){
 const status=decode(join(dir,'status.pcm')),steer=decode(join(dir,'steer.pcm')),bed=status.subarray(0,1600);
 const definitions=[['status',status,'status','fleet check status'],['steer',steer,'steer','fleet tell task one check the second case']];const cases=[];
 for(const [name,input,expected,reference] of definitions){cases.push([name+'-original',input,expected,reference],[name+'-quiet',quiet(input),expected,reference],[name+'-silence',concat(new Int16Array(6400),input,new Int16Array(8000)),expected,reference],[name+'-low-background',lowNoise(input,bed),expected,reference],[name+'-long-pause',longPause(input),expected,reference]);}
 // This fixture has a known quiet gap after its wake word; this is not a general wake-word cutter.
 cases.push(['status-explicit-send-no-wake',status.subarray(Math.min(11200,status.length)),'status','check status']);
 cases.push(['steer-clipped-negative',steer.subarray(Math.min(19200,steer.length)), 'none',null]);
 const totals={before:{route:0,verbatim:0},after:{route:0,verbatim:0}};
 for(const [name,input,expected,reference] of cases){const pair=[];for(const mode of ['before','after']){const result=await transcribe(mode==='after'?padded(input):input);const parsed=classify(result,mode==='after'),route=routeMatch(parsed,expected),verbatim=reference!==null&&norm(result)===reference;if(route)totals[mode].route++;if(verbatim)totals[mode].verbatim++;pair.push(`${mode}: route=${route?'pass':'fail'}${reference===null?'':`, words=${verbatim?'exact':'different'}`}`);}console.log(name+' '+pair.join(' | '));}
 console.log(`Exact safe route: before ${totals.before.route}/${cases.length}; after ${totals.after.route}/${cases.length}.`);
 console.log(`Normalized exact words: before ${totals.before.verbatim}/${cases.length-1}; after ${totals.after.verbatim}/${cases.length-1}.`);
 console.log('The no-wake case is intentional: old gate declines it, explicit Send allows read-only status.');
 console.log('Single synthetic run; no acoustic, hardware or general accuracy claim.');
 return totals;
}
if(require.main===module){const dir=process.argv[2];if(!dir){console.error('Pass the directory containing generated status.pcm and steer.pcm.');process.exitCode=1;}else evaluate(resolve(dir)).catch(()=>{console.error('Local synthetic speech evaluation unavailable.');process.exitCode=1;});}
module.exports={quiet,lowNoise,longPause,padded,classify,routeMatch};

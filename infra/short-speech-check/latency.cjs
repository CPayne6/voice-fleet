'use strict';
// Opt-in: local generated fixtures only, after explicit submission, no dispatch or transcript logs.
const {readFileSync}=require('node:fs');const {join,resolve}=require('node:path');const {performance}=require('node:perf_hooks');
const {transcribe}=require('../../apps/voice/dist/audio');const {longPause,classify,routeMatch}=require('./evaluate.cjs');
// Experimental candidate only; not connected to production transcription.
function trimAfterSend(samples){let last=samples.length-1;while(last>=0&&samples[last]===0)last--;if(last<0)return samples;const end=Math.min(samples.length,last+1+8000);return end<samples.length?samples.subarray(0,end):samples;}
function decode(file){const b=readFileSync(file);if(b.length<3200||b.length>1_000_000||b.length%2)throw Error('Invalid synthetic fixture');const out=new Int16Array(b.length/2);for(let i=0;i<out.length;i++)out[i]=b.readInt16LE(i*2);return out;}
function withTail(input){const out=new Int16Array(input.length+48000);out.set(input);return out;}
const norm=text=>text.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
async function run(dir){
 const status=decode(join(dir,'status.pcm')),steer=decode(join(dir,'steer.pcm'));
 const cases=[['status-original',status,'status'],['status-tail',withTail(status),'status'],['status-pause-tail',withTail(longPause(status)),'status'],['steer-original',steer,'steer'],['steer-tail',withTail(steer),'steer'],['steer-pause-tail',withTail(longPause(steer)),'steer'],['steer-clipped-negative',withTail(steer.subarray(19200)),'none']];
 await transcribe(status);let safe=true;
 for(const [name,input,expected] of cases){const times={baseline:[],trimmed:[]};let matched=true,same=true;const reduced=trimAfterSend(input);
  for(let round=0;round<3;round++){const answers={};for(const mode of round%2?['trimmed','baseline']:['baseline','trimmed']){const begin=performance.now();const text=await transcribe(mode==='trimmed'?reduced:input);times[mode].push(performance.now()-begin);answers[mode]=text;if(!routeMatch(classify(text,true),expected))matched=false;}if(expected!=='none'&&norm(answers.baseline)!==norm(answers.trimmed))same=false;}
  safe&&=matched&&same;console.log(`${name}: baseline=${Math.round(median(times.baseline))}ms trimmed=${Math.round(median(times.trimmed))}ms samples=${input.length}->${reduced.length} route=${matched?'pass':'fail'} words=${same?'same':'different'}`);
 }
 console.log('Three warm paired runs per case; fixed synthetic fixtures only. '+(safe?'All exact route and word checks passed.':'A recognition check failed.'));
 if(!safe)process.exitCode=1;
}
if(require.main===module){if(!process.argv[2]){console.error('Pass the generated fixture directory.');process.exitCode=1;}else run(resolve(process.argv[2])).catch(()=>{console.error('Local latency evaluation unavailable.');process.exitCode=1;});}

module.exports={trimAfterSend};

'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {trimAfterSend}=require('./latency.cjs');
test('experimental tail trim preserves nonzero quiet speech and all interior pauses',()=>{
 const samples=new Int16Array(48000);samples[100]=1;samples[18000]=-1;samples[30000]=2;
 const trimmed=trimAfterSend(samples);assert.equal(trimmed.length,38001);assert.equal(trimmed[100],1);assert.equal(trimmed[18000],-1);assert.equal(trimmed[30000],2);assert.equal(samples.length,48000);
 const quietTail=new Int16Array(24000);quietTail[1]=100;quietTail[23999]=1;assert.equal(trimAfterSend(quietTail),quietTail);
 const silent=new Int16Array(16000);assert.equal(trimAfterSend(silent),silent);
});

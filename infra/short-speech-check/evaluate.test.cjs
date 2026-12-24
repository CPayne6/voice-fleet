'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {quiet,lowNoise,longPause,padded,classify,routeMatch}=require('./evaluate.cjs');
test('deterministic edits remain bounded, use existing residual input and preserve source',()=>{
 const input=Int16Array.from([100,200,300,400]),bed=Int16Array.from([2,-2]);
 assert.deepEqual([...quiet(input)],[35,70,105,140]);assert.deepEqual([...lowNoise(input,bed)],[140,160,340,360]);assert.deepEqual([...input],[100,200,300,400]);
 assert.equal(padded(input).length,input.length+9600);assert.equal(longPause(input).length,input.length+24000);assert.throws(()=>lowNoise(input,new Int16Array()));
});
test('comparison checks exact task target and rejects unwoken mutation',()=>{
 assert.equal(routeMatch(classify('Fleet, check status.',false),'status'),true);
 assert.equal(routeMatch(classify('check status',false),'status'),false);assert.equal(routeMatch(classify('check status',true),'status'),true);
 assert.equal(routeMatch(classify('Fleet, tell task one, check the second case.',true),'steer'),true);
 assert.equal(routeMatch(classify('Fleet, tell task two, check the second case.',true),'steer'),false);
 assert.equal(routeMatch(classify('tell task one, check the second case.',true),'none'),true);
 assert.equal(routeMatch(classify('Fleet, approve task one',true),'none'),true);
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {exactCommand}=require('./run.cjs');
test('only an explicit wake and exact paired session instruction reach the hosted fixture',()=>{
 assert.match(exactCommand('Fleet, tell session atlas on paired to make the first change.'),/^tell session atlas/i);
 for(const text of ['tell session atlas on paired to make the first change','Fleet, tell session beta on paired to make the first change','Fleet, tell session atlas on other to make the first change','Fleet, tell session atlas or beta on paired to make the first change','Fleet, tell session atlas on paired to approve the change','Fleet, check status'])assert.throws(()=>exactCommand(text));
});

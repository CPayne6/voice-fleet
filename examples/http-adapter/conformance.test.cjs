'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {startFixture}=require('./conformance-fixture.cjs');
const {runConformance,malformedChecks}=require('./conformance.cjs');

test('conformance runs against the actual Fleet client and disposable reference adapter',async()=>{
 const fixture=await startFixture();try{await runConformance(fixture);await malformedChecks();}finally{await fixture.close();}
});
test('conformance rejects an incorrect delivery oracle and refuses non-loopback targets',async()=>{
 const fixture=await startFixture();try{
  await assert.rejects(runConformance({...fixture,baseUrl:'https://example.invalid'}),/isolated literal-loopback/);
  await assert.rejects(runConformance({...fixture,deliveries:()=>[]}));
 }finally{await fixture.close();}
});

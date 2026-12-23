'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {enroll,origin,client}=require('./enroll.cjs');
test('enrollment keeps proof out of verification URL and validates the claim',async()=>{
 let captured,proof,requestCount=0; const request=async(route,body)=>{requestCount++;if(route.endsWith('/start')){captured=body;proof=body.proof;return {id:'00000000-0000-4000-8000-000000000001',code:'aaaaaaaa-bbbbbbbb-cccccccc-dddddddd',verificationUri:'https://fleet.test/device?code=aaaaaaaa-bbbbbbbb-cccccccc-dddddddd',expiresAt:new Date(Date.now()+60000).toISOString(),intervalSeconds:1};}if(route.endsWith('/poll')){assert.equal(body.proof,proof);return {status:'approved'};}return {id:'00000000-0000-4000-8000-000000000001',bindings:[{id:'00000000-0000-4000-8000-000000000002',...captured.bindings[0],grant:'read'}]};};
 let shown=''; const binding=await enroll({base:'https://fleet.test',ownerOrigin:'https://fleet.test',agents:[{provider:'codex',displayName:'local'}],request,show:()=>{},qr:s=>{shown=s},wait:async()=>{}});assert.equal(binding.proof,proof);assert.equal(requestCount,3);assert(!shown.includes(proof));assert.equal(captured.bindings[0].provider,'codex');
});
test('rejects non-HTTPS origins, malicious verification origins, and redirects',async()=>{
 assert.throws(()=>origin('http://fleet.test'));const request=async()=>({id:'00000000-0000-4000-8000-000000000001',code:'abcd',verificationUri:'https://evil.test/device?code=abcd',expiresAt:new Date(Date.now()+60000).toISOString()});await assert.rejects(enroll({base:'https://fleet.test',ownerOrigin:'https://fleet.test',agents:[{provider:'claude',displayName:'local'}],request}),/verification/);
 const send=client('https://fleet.test',async(url,options)=>{assert.equal(options.redirect,'error');return {ok:false,status:403}});await assert.rejects(send('/api/devices/start',{}));
});

'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {Readable}=require('node:stream');const {createHandler,linuxPath}=require('./bridge.cjs');
const secret='A'.repeat(43);
function request(handler,body,authorization='Bearer '+secret){const req=Readable.from([body]);req.headers={authorization,'content-type':'application/octet-stream'};req.method='POST';req.url='/turn';const response={writeHead(status){this.status=status;},end(data){this.body=data;}};return handler(req,response).then(()=>response);}
test('only one authenticated bounded PCM turn is processed',async()=>{
 let calls=0;const handler=createHandler(secret,async samples=>{calls++;assert.deepEqual([...samples],[1,-2]);return 'Fixture reply.';});
 assert.equal((await request(handler,Buffer.from([1,0,254,255]),'Bearer wrong')).status,401);
 const accepted=await request(handler,Buffer.from([1,0,254,255]));assert.equal(accepted.status,200);assert.deepEqual(JSON.parse(accepted.body),{text:'Fixture reply.'});
 assert.equal((await request(handler,Buffer.from([1,0]))).status,409);assert.equal(calls,1);
});
test('odd and oversized PCM are refused without processing',async()=>{
 for(const body of [Buffer.from([1]),Buffer.alloc(480002)]){let calls=0;const response=await request(createHandler(secret,async()=>{calls++;return ''; }),body);assert.equal(response.status,400);assert.equal(calls,0);}
});
test('converts a workspace path without a shell',()=>assert.equal(linuxPath('C:\\Users\\fixture\\work space'),'/mnt/c/Users/fixture/work space'));

test('real SDK and Linux reference provider return the paired spoken reply', {skip:!process.env.FLEET_USB_LINUX_NODE},async()=>{
 const {startReference,makeProcessTurn}=require('./bridge.cjs');const {once}=require('node:events');
 const {broker,worker}=await startReference(process.env.FLEET_USB_LINUX_NODE);
 try{const turn=makeProcessTurn(broker,async()=> 'Fleet, tell session notes on paired to remember the login form');assert.equal(await turn(new Int16Array([0,0])), 'Response from notes on paired: Saved your note locally.');}
 finally{worker.stdin.end('{"type":"stop"}\n');await Promise.race([once(worker,'exit'),new Promise((_,reject)=>setTimeout(()=>{worker.kill();reject(Error('Reference worker did not exit'));},5000))]);}
});

test('opt-in manual session accepts at most three turns and logs only fixed markers',async()=>{
 const markers=[];let n=0;const handler=createHandler(secret,async()=>{n++;return n===1?'Response from notes on paired: Saved your note locally.':'No response.';},undefined,3,marker=>markers.push(marker));
 for(let i=0;i<3;i++)assert.equal((await request(handler,Buffer.from([1,0]))).status,200);
 assert.equal((await request(handler,Buffer.from([1,0]))).status,409);assert.equal(n,3);
 assert.deepEqual(markers,['received','reference note success','received','failed','received','failed']);
 assert.throws(()=>createHandler(secret,async()=>'',undefined,4));
});

test('authenticated readiness checks dependencies and does not consume a turn',async()=>{
 const markers=[];let available=true;const handler=createHandler(secret,async()=>'fixture',undefined,1,x=>markers.push(x),async()=>available);
 const ready=async authorization=>{const req=Readable.from([]);req.method='GET';req.url='/ready';req.headers={authorization};const response={writeHead(status){this.status=status;},end(data){this.body=data;}};await handler(req,response);return response;};
 assert.equal((await ready('Bearer wrong')).status,401);available=false;assert.equal((await ready('Bearer '+secret)).status,503);available=true;const result=await ready('Bearer '+secret);assert.equal(result.status,200);assert.deepEqual(JSON.parse(result.body),{ready:true});
 assert.equal((await request(handler,Buffer.from([1,0]))).status,200);assert.equal((await ready('Bearer '+secret)).status,503);assert.deepEqual(markers,['not ready','ready','received','failed','not ready']);
});

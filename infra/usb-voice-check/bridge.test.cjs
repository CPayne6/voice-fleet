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
 try{const status=makeProcessTurn(broker,async()=> 'check status');assert.match(await status(new Int16Array([0,0])),/^Session notes on paired is running\./);const turn=makeProcessTurn(broker,async()=> 'Fleet, take a note.');assert.equal(await turn(new Int16Array([0,0])), 'Saved the test note.');const denied=makeProcessTurn(broker,async()=> 'approve the note');assert.equal(await denied(new Int16Array([0,0])), 'Say check status or take a note.');assert.match(await status(new Int16Array([0,0])),/1 notes saved locally/);}
 finally{worker.stdin.end('{"type":"stop"}\n');await Promise.race([once(worker,'exit'),new Promise((_,reject)=>setTimeout(()=>{worker.kill();reject(Error('Reference worker did not exit'));},5000))]);}
});

test('opt-in manual session accepts at most three turns and logs only fixed markers',async()=>{
 const markers=[];let n=0;const handler=createHandler(secret,async()=>{n++;return n===1?'Saved the test note.':'No response.';},undefined,3,marker=>markers.push(marker));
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

test('explicit tap accepts only the two fixed command families with optional wake word',()=>{
 const {fixtureCommand}=require('./bridge.cjs');
 for(const input of ['check status','Status!','Fleet, check status.','FLEET: STATUS?','Fleet, Fleet, check the status.','Fleet. Fleet, check status','Could you check the status, please?','How are my tasks doing?',"What's the status?","How's session notes on paired doing?",'Please check session notes on paired.'])assert.equal(fixtureCommand(input)?.kind,'status');
 for(const input of ['take a note','Save a note!','Fleet, take a note.','FLEET: save a note?','Fleet Fleet take a note.','Could you save a note, please?','Please take a note.'])assert.equal(fixtureCommand(input)?.kind,'note');
 for(const input of ['', 'fleet', 'check status and delete everything','take a note and delete everything','approve the note','check session unknown on paired','check session notes on other','check session notes','status of task one','tell session notes on paired to run a command','fleetwood status'])assert.equal(fixtureCommand(input),null);
});

test('status outcome uses a fixed content-free success marker',async()=>{
 const markers=[];const handler=createHandler(secret,async()=> 'Session notes on paired is running. Response: 0 notes saved locally.',undefined,1,x=>markers.push(x));
 assert.equal((await request(handler,Buffer.from([1,0]))).status,200);assert.deepEqual(markers,['received','status success']);
});

test('USB speech is authenticated, independent of turn quota, and available after final turn',async()=>{
 const {EventEmitter}=require('node:events');let finishCalled=false,speechCalls=0;
 const handler=createHandler(secret,async()=> 'fixture response',()=>{finishCalled=true;},1,()=>{},async()=>true,async(actor,body)=>{speechCalls++;assert.equal(actor,'usb');assert.deepEqual(body,{text:'fixture'});return Buffer.from('fixture wav');});
 async function exchange(method,url,body,authorization='Bearer '+secret){const req=Readable.from(body?[body]:[]);req.method=method;req.url=url;req.headers={authorization,'content-type':url==='/speech'?'application/json':'application/octet-stream'};const res=new EventEmitter();res.writeHead=function(status,headers){this.status=status;this.headers=headers;};res.end=function(value){this.body=value;this.writableEnded=true;this.emit('finish');};await handler(req,res);return res;}
 assert.equal((await exchange('POST','/speech',Buffer.from('{"text":"fixture"}'),'Bearer wrong')).status,401);
 assert.equal((await exchange('POST','/turn',Buffer.from([1,0]))).status,200);
 const ready=await exchange('GET','/ready');assert.equal(ready.status,200);assert.equal(JSON.parse(ready.body).ready,true);
 const audio=await exchange('POST','/speech',Buffer.from('{"text":"fixture"}'));assert.equal(audio.status,200);assert.equal(audio.headers['content-type'],'audio/wav');assert.equal(speechCalls,1);
 assert.equal((await exchange('POST','/turn',Buffer.from([1,0]))).status,409);assert.equal(finishCalled,false);
});

test('note confirmation does not claim a save when the broker cannot confirm',async()=>{
 const {makeProcessTurn}=require('./bridge.cjs');const turn=makeProcessTurn({},async()=> 'please save a note');
 assert.equal(await turn(new Int16Array([0,0])), "I couldn't confirm the test note was saved.");
});

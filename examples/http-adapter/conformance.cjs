'use strict';
// Runs only against a disposable literal-loopback fixture, never a real provider.
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {resolve}=require('node:path');
const {HttpSessionConnector}=require('../../packages/fleet/dist/session-connector');
const {VoiceRoom}=require('../../apps/control/dist/voice-room');
const {handleTranscript}=require('../../apps/voice/dist/commands');

async function runConformance(fixture){
 const {baseUrl,token,ids,deliveries}=fixture;
 const url=new URL(baseUrl);
 if(url.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)throw Error('Fixture must be an isolated literal-loopback HTTP URL');
 let stage='list and progress';
 try {
 const connector=new HttpSessionConnector({baseUrl,token,timeoutMs:2000});
 const rows=await connector.listSessions();
 assert.equal(rows.length,5);assert.deepEqual(new Set(rows.map(row=>row.id)),new Set(Object.values(ids)));
 assert.equal((await connector.inspectProgress(ids.write)).sessionId,ids.write);
 assert.equal((await connector.inspectProgress(ids.read)).canFollowUp,false);
 stage='voice routing and ambiguity';
 const voice=new VoiceRoom({list:async()=>{throw Error('Unexpected local fallback');}},()=>{},false,undefined,new Map([['fixture',connector]]));
 const control={...voice.connectorVoiceControls(),status:async()=>'',queue:async()=>{}};
 const ask=text=>handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text})),control);
 assert.match(await ask('list sessions on fixture'),/atlas/);
 assert.match(await ask('check session atlas on fixture'),/running/);
 assert.match(await ask('tell session shared on fixture to check the case'),/ambiguous/);
 assert.match(await ask('tell session readonly on fixture to check the case'),/follow.up|not accepting|not available|cannot/i);
 assert.deepEqual(deliveries(),[]);
 assert.match(await ask('tell session atlas on fixture to check the case'),/accepted/i);
 assert.deepEqual(deliveries(),[{sessionId:ids.write,message:'check the case'}]);
 stage='duplicate and read-only follow-ups';
 const follow={message:'fixture duplicate',idempotencyKey:'fixture-idempotency-key'};
 const [first,second]=await Promise.all([connector.sendFollowUp(ids.other,follow),connector.sendFollowUp(ids.other,follow)]);
 assert.deepEqual(first,second);assert.deepEqual(deliveries(),[{sessionId:ids.write,message:'check the case'},{sessionId:ids.other,message:follow.message}]);
 await assert.rejects(connector.sendFollowUp(ids.write,follow),{code:'conflict'});
 await assert.rejects(connector.sendFollowUp(ids.read,{...follow,idempotencyKey:'fixture-readonly'}),{code:'denied'});
 stage='authentication failure';
 const denied=new HttpSessionConnector({baseUrl,token:token+'invalid',timeoutMs:2000});
 await assert.rejects(denied.listSessions(),{code:'denied'});
 assert.equal(deliveries().length,2);
 } catch { throw Error('Conformance failed: '+stage); }
}
async function malformedChecks(){
 const row={id:'duplicate',name:'fixture',state:'running',canFollowUp:true};
 const server=createServer((request,response)=>{
  if(request.url==='/receipt/v1/sessions/follow-ups') {response.writeHead(202,{'content-type':'application/json'});response.end(JSON.stringify({sessionId:'wrong',idempotencyKey:'fixture-key',requestId:'fixture'}));return;}
  response.writeHead(200,{'content-type':'application/json'});
  if(request.url==='/duplicate/v1/sessions')response.end(JSON.stringify({sessions:[row,row]}));
  else if(request.url.startsWith('/progress/v1/sessions/progress?'))response.end(JSON.stringify({sessionId:'wrong',state:'running',canFollowUp:true}));
  else response.end('{invalid');
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try {const base='http://127.0.0.1:'+server.address().port;for(const path of ['/duplicate','/invalid'])await assert.rejects(new HttpSessionConnector({baseUrl:base+path,token:'fixture'}).listSessions(),{code:'invalid-response'});
  await assert.rejects(new HttpSessionConnector({baseUrl:base+'/progress',token:'fixture'}).inspectProgress('fixture'),{code:'invalid-response'});
  await assert.rejects(new HttpSessionConnector({baseUrl:base+'/receipt',token:'fixture'}).sendFollowUp('fixture',{message:'fixture',idempotencyKey:'fixture-key'}),{code:'invalid-response'});}
 finally{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
}
async function main(){
 const fixtureModule=process.argv[2]?resolve(process.argv[2]):require.resolve('./conformance-fixture.cjs');
 const fixture=await require(fixtureModule).startFixture();
 try{await runConformance(fixture);await malformedChecks();console.log('HTTP adapter conformance passed against disposable loopback fixtures.');}
 finally{await fixture.close();}
}
if(require.main===module)main().catch(error=>{console.error(error.message?.startsWith('Conformance failed: ')?error.message:'HTTP adapter conformance failed. Check fixture behavior and Fleet contract.');process.exitCode=1;});
module.exports={runConformance,malformedChecks};

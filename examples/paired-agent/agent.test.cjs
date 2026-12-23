const test = require('node:test');
const assert = require('node:assert/strict');
const { execute, transport } = require('./agent.cjs');
const binding = {sessionId:'session',generation:'gen',grant:'followup'};
const item = {id:'op',op:'followup',sessionId:'session',generation:'gen',message:'check tests',idempotencyKey:'key'};
test('agent requires exact generation and atomic provider follow-up', async () => {
  let writes = 0;
  const provider = {async snapshot(){return {sessionId:'session',generation:'gen',state:'running',canFollowUp:true}},async acceptIfGeneration(x){writes++;return {kind:'accepted',sessionId:x.sessionId,generation:x.expectedGeneration,idempotencyKey:x.idempotencyKey,requestId:'receipt',response:'Tests passed.'}}};
  assert.equal((await execute(binding,item,provider)).response,'Tests passed.');
  await assert.rejects(execute(binding,{...item,generation:'other'},provider));
  await assert.rejects(execute({...binding,grant:'read'},item,provider));
  await assert.rejects(execute(binding,item,{...provider,snapshot:async()=>({sessionId:'session',generation:'new',state:'running',canFollowUp:true})}));
  assert.equal(writes,1);
});
test('transport refuses arbitrary endpoint and non-loopback plaintext', async () => {
  assert.throws(()=>transport({origin:'http://example.com',clientId:'a',clientSecret:'b'}));
  const send = transport({origin:'http://127.0.0.1:3210',clientId:'a',clientSecret:'b'},async()=>new Response('{}'));
  await assert.rejects(send('/api/jobs',{}));
});

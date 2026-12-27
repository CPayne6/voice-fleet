'use strict';

const assert = require('node:assert/strict');
const {VoiceRoom} = require('../../apps/control/dist/voice-room');
const {handleTranscript} = require('../../apps/voice/dist/commands');

// Only use an isolated fixture. This check creates one empty test environment.
async function checkLauncher({fresh, creations}) {
  const manager = fresh();
  assert.deepEqual(manager.capabilities,{projects:['atlas'],canProvision:true,canStart:false,canFollowUp:false});
  const request = {name:'scout',project:'atlas',idempotencyKey:'launch-1'};
  const denied = {code:'denied'};
  await assert.rejects(manager.provisionSession({...request,project:'other'}),denied);
  for (const key of ['message','initial_prompt','tool','sessionId','path','command'])
    await assert.rejects(manager.provisionSession({...request,[key]:'unexpected'}),{code:'invalid-request'});
  assert.equal(creations(),0);
  const receipt = await manager.provisionSession(request);
  assert.ok(receipt.requestId && receipt.sessionId);
  assert.equal(receipt.idempotencyKey,request.idempotencyKey);
  assert.deepEqual(Object.keys(receipt).sort(),['idempotencyKey','requestId','sessionId']);
  // A fresh connector may replay the receipt or refuse an already-spent key.
  try { assert.deepEqual(await fresh().provisionSession(request),receipt); }
  catch (error) { assert.equal(error.code,'conflict'); }
  await assert.rejects(fresh().provisionSession({...request,name:'different'}),{code:'conflict'});
  assert.equal(creations(),1);
  await assert.rejects(manager.listSessions(),denied);
  await assert.rejects(manager.inspectProgress(receipt.sessionId),denied);
  await assert.rejects(manager.sendFollowUp(receipt.sessionId,{message:'check tests',idempotencyKey:'turn-1'}),denied);

  const messages = [];
  let paired;
  const voice = new VoiceRoom({},()=>{},false,undefined,new Map([['lab',manager]]),undefined,
    async name => name === 'paired' ? paired : undefined);
  try {
    const identity = 'phone-fixture';
    voice.sessions.set(identity,Date.now()+30000);
    const controls = {...voice.connectorVoiceControls(),status:async()=>'',queue:async()=>{}};
    const say = text => handleTranscript(Buffer.from(JSON.stringify({type:'transcript',text})),controls,undefined,identity);
    const send = 'tell session scout on paired to check tests';
    assert.equal(await say(send),'Unknown connector.');
    assert.match(await say(send.replace('paired','lab')), /list sessions on paired/);
    // Deliberately reuse the alias but bind the plugin to a distinct ID.
    paired = {
      listSessions:async()=>[{id:'approved-binding',name:'scout',generation:'g',canFollowUp:true,state:'running'}],
      inspectProgress:async sessionId=>({sessionId,generation:'g',state:'running',canFollowUp:true}),
      sendFollowUp:async (sessionId,turn)=>{
        messages.push([sessionId,turn.expectedGeneration,turn.message]);
        return {sessionId,generation:'g',requestId:'turn',idempotencyKey:turn.idempotencyKey};
      },
    };
    assert.match(await say(send),/Instruction accepted/);
    paired = undefined;
    assert.equal(await say(send),'Unknown connector.');
    assert.deepEqual(messages,[['approved-binding','g','check tests']]);
    assert.equal(creations(),1);
  } finally { await voice.close(); }
}

module.exports = {checkLauncher};

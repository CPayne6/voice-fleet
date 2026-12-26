'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {issue,claudeIdentity}=require('./claude-existing.cjs');

test('host hook proof binds exact session, workspace, tool, arguments and is one-use', t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-hook-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const input={hook_event_name:'PreToolUse',tool_name:'mcp__plugin_fleet-connect_fleet-connect__reply_to_phone',session_id:'11111111-1111-4111-8111-111111111111',cwd:home,tool_input:{receipt:'r',answer:'test answer',_fleetProof:'untrusted'}};
  const args=issue(input,{home,now:()=>1000});assert.notEqual(args._fleetProof,'untrusted');
  const params={name:'reply_to_phone',arguments:args};
  assert.deepEqual(claudeIdentity({params,home,now:()=>1001}),{localIdentity:'claude:'+input.session_id,workspace:fs.realpathSync(home)});
  assert.equal(claudeIdentity({params,home,now:()=>1002}),null);
  const second=issue(input,{home,now:()=>1000});second.answer='changed';
  assert.equal(claudeIdentity({params:{name:'reply_to_phone',arguments:second},home,now:()=>1001}),null);
  const third=issue(input,{home,now:()=>1000});
  assert.equal(claudeIdentity({params:{name:'reply_to_phone',arguments:third},home,now:()=>31001}),null);
  assert.throws(()=>issue({...input,agent_id:'subagent'},{home}));
  assert.throws(()=>issue({...input,tool_name:'mcp__other__reply_to_phone'},{home}));
});

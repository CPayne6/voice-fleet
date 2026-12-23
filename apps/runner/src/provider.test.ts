import test from 'node:test';
import assert from 'node:assert/strict';
import { invocation, pairedInvocation, providerSessionId } from './provider';
import { projectProviderEvents } from '@fleet/agent-sdk';
const id = '00000000-0000-4000-8000-000000000001';
test('paired invocations use explicit IDs without implicit latest selection', () => {
  for (const provider of ['claude','codex'] as const) {
    const args = pairedInvocation(provider,id).args;
    assert.ok(args.includes(id));
    assert.ok(args.includes(provider === 'claude' ? '--resume' : 'resume'));
    assert.ok(!args.includes('--continue') && !args.includes('--last'));
    assert.throws(() => pairedInvocation(provider,'../../other'));
  }
  const claude = pairedInvocation('claude',id).args;
  assert.equal(claude[claude.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.ok(!invocation('codex',false).args.includes('resume'));
});
test('session identity must come from matching explicit structured events', () => {
  const claude = JSON.stringify({type:'system',subtype:'init',session_id:id});
  const codex = JSON.stringify({type:'thread.started',thread_id:id});
  assert.equal(providerSessionId('claude',claude),id);
  assert.equal(providerSessionId('codex',codex),id);
  assert.throws(() => providerSessionId('codex',JSON.stringify({type:'item.completed',text:'secret'})));
  assert.throws(() => providerSessionId('claude',claude+'\n'+JSON.stringify({type:'system',subtype:'init',session_id:'00000000-0000-4000-8000-000000000002'})));
});

test('structured events project only bounded lifecycle labels', () => {
  const claude = [ {type:'system',subtype:'init',session_id:id}, {type:'assistant',message:{text:'private content'}}, {type:'result',subtype:'success',result:'secret'} ];
  const codex = [ {type:'thread.started',thread_id:id}, {type:'turn.started'}, {type:'item.completed',item:{type:'command_execution',output:'private command output'}}, {type:'turn.completed'} ];
  assert.deepEqual(projectProviderEvents('claude',claude.map(value => JSON.stringify(value)).join('\n')),['started','progress','completed']);
  assert.deepEqual(projectProviderEvents('codex',codex.map(value => JSON.stringify(value)).join('\n')),['started','progress','completed']);
  assert.deepEqual(projectProviderEvents('codex',JSON.stringify({type:'turn.failed',error:'private'})),['failed']);
  assert.ok(projectProviderEvents('claude',Array.from({length:100},(_,i)=>JSON.stringify(i%2 ? {type:'assistant'} : {type:'system',subtype:'init'})).join('\n')).length <= 32);
});

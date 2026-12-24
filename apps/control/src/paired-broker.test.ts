import test from 'node:test';
import assert from 'node:assert/strict';
import { PairedBroker, pairedNamespace } from './paired-broker';

const binding = {id:'a',sessionId:'provider-1',generation:'generation-1',grant:'followup' as const};
test('paired broker binds identity and generation and rejects revoked results', async () => {
  let active = true;
  const store = {
    async list() { return active ? [{...binding,status:'claimed',displayName:'atlas',expiresAt:'2099-01-01T00:00:00.000Z'}] : []; },
    async authorize(id:string,proof:string,session:string,generation:string) { return active && id===binding.id && proof==='secret' && session===binding.sessionId && generation===binding.generation ? binding : null; },
  };
  const broker = new PairedBroker(store);
  const connector = pairedNamespace(store,broker);
  assert.deepEqual((await connector.listSessions()).map(row=>[row.id,row.name,row.canFollowUp]), [['a','atlas',true]]);
  const live = connector.inspectProgress('a');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await broker.poll('a','wrong','provider-1','generation-1').catch(()=>null), null);
  const op = await broker.poll('a','secret','provider-1','generation-1');
  assert.ok(op);
  await broker.result('a','secret','provider-1','generation-1',op.id,{sessionId:'provider-1',generation:'generation-1',state:'running',canFollowUp:true,summary:'Actual provider reply'});
  assert.equal((await live).summary, 'Actual provider reply');
  const pending = connector.inspectProgress('a');
  await new Promise(resolve => setImmediate(resolve));
  const next = await broker.poll('a','secret','provider-1','generation-1');
  assert.ok(next);
  active = false;
  await assert.rejects(broker.result('a','secret','provider-1','generation-1',next.id,{}));
  await assert.rejects(pending);
});

test('duplicate aliases are visible for clarification but cannot be targeted, and read grants cannot write', async () => {
  const row = {...binding,grant:'read' as const,status:'claimed',displayName:'atlas',expiresAt:'2099-01-01T00:00:00.000Z'};
  const store = { async list() { return [row,{...row,id:'b'}]; }, async authorize() { return row; } };
  const broker = new PairedBroker(store);
  const namespace=pairedNamespace(store,broker);
  assert.deepEqual((await namespace.listSessions()).map(item=>item.name), ['atlas','atlas']);
  await assert.rejects(namespace.inspectProgress('a'));
  await assert.rejects(namespace.sendFollowUp('b',{message:'hello',idempotencyKey:'two'}));
  await assert.rejects(broker.connector(row,'atlas').sendFollowUp(row.sessionId,{message:'hello',idempotencyKey:'one'}));
});

test('discovery and selecting one agent do not wait for another offline agent', async () => {
  const rows = [{...binding,status:'claimed',displayName:'atlas',expiresAt:'2099-01-01'}, {...binding,id:'b',sessionId:'other',displayName:'bravo',status:'claimed',expiresAt:'2099-01-01'}];
  const store = {async list(){return rows;},async authorize(id:string,proof:string,session:string,generation:string){const row=rows.find(item=>item.id===id && item.sessionId===session && item.generation===generation);return proof==='secret' && row ? row : null;}};
  const broker = new PairedBroker(store);
  const connector = pairedNamespace(store,broker);
  assert.deepEqual((await connector.listSessions()).map(row=>row.name),['atlas','bravo']);
  const status = connector.inspectProgress('a');
  await new Promise(resolve=>setImmediate(resolve));
  const op = await broker.poll('a','secret','provider-1','generation-1');
  assert.ok(op);
  await broker.result('a','secret','provider-1','generation-1',op.id,{sessionId:'provider-1',generation:'generation-1',state:'running',canFollowUp:true});
  assert.equal((await status).state,'running');
  assert.equal(await broker.poll('b','secret','other','generation-1'),null);
});
test('follow-up key is dispatched once even after accepted response', async () => {
  const row = {...binding,status:'claimed',displayName:'atlas',expiresAt:'2099-01-01'};
  const store = {async list(){return [row];},async authorize(){return row;}};
  const broker = new PairedBroker(store);
  const connector = broker.connector(binding,'atlas');
  const request = {message:'check tests',idempotencyKey:'one'};
  const first = connector.sendFollowUp(binding.sessionId,request);
  await new Promise(resolve=>setImmediate(resolve));
  const op = await broker.poll(binding.id,'proof',binding.sessionId,binding.generation);
  assert.ok(op);
  await broker.result(binding.id,'proof',binding.sessionId,binding.generation,op.id,{sessionId:binding.sessionId,generation:binding.generation,idempotencyKey:'one',requestId:'receipt',response:'Checks passed.'});
  assert.equal((await first).requestId,'receipt');
  await assert.rejects(connector.sendFollowUp(binding.sessionId,request));
  assert.equal(await broker.poll(binding.id,'proof',binding.sessionId,binding.generation),null);
});

test('revocation after agent response suppresses the result before voice delivery', async () => {
  let active = true; let queries = 0;
  const row = {...binding,status:'claimed',displayName:'atlas',expiresAt:'2099-01-01'};
  const store = {async list(){ queries++; if (queries >= 4) active = false; return active ? [row] : []; }, async authorize(){return active ? row : null;} };
  const broker = new PairedBroker(store);
  const connector = pairedNamespace(store,broker);
  const pending = connector.inspectProgress('a');
  await new Promise(resolve=>setImmediate(resolve));
  const op = await broker.poll('a','proof','provider-1','generation-1');
  assert.ok(op);
  await broker.result('a','proof','provider-1','generation-1',op.id,{sessionId:'provider-1',generation:'generation-1',state:'running',canFollowUp:true});
  await assert.rejects(pending);
});
test('result acknowledgement retries are idempotent and revoked receipts fail closed',async()=>{
 let active=true;const row={...binding,status:'claimed',displayName:'atlas',expiresAt:'2099-01-01'};const store={async list(){return active?[row]:[];},async authorize(id:string,proof:string,session:string,generation:string){return active&&id===binding.id&&proof==='secret'&&session===binding.sessionId&&generation===binding.generation?binding:null;}};const broker=new PairedBroker(store),pending=broker.connector(binding,'atlas').inspectProgress(binding.sessionId);await new Promise(resolve=>setImmediate(resolve));const op=await broker.poll(binding.id,'secret',binding.sessionId,binding.generation);assert.ok(op);const result={sessionId:binding.sessionId,generation:binding.generation,state:'running',canFollowUp:true};await Promise.all([broker.result(binding.id,'secret',binding.sessionId,binding.generation,op.id,result),broker.result(binding.id,'secret',binding.sessionId,binding.generation,op.id,result)]);assert.equal((await pending).state,'running');await broker.result(binding.id,'secret',binding.sessionId,binding.generation,op.id,result);await assert.rejects(broker.result(binding.id,'secret',binding.sessionId,binding.generation,op.id,{...result,state:'failed'}));await assert.rejects(broker.result(binding.id,'wrong',binding.sessionId,binding.generation,op.id,result));active=false;await assert.rejects(broker.result(binding.id,'secret',binding.sessionId,binding.generation,op.id,result));
});
test('receipt capacity evicts oldest and expired receipts cannot authorize replay',async()=>{
 const row={...binding,status:'claimed',displayName:'atlas',expiresAt:'2099-01-01'},store={async list(){return [row];},async authorize(){return binding;}};const broker=new PairedBroker(store);const receipts=(broker as any).receipts as Map<string,{binding:typeof binding;digest:string;expires:number}>;for(let i=0;i<10000;i++)receipts.set('fixture-'+i,{binding,digest:'x',expires:Date.now()+600000});const pending=broker.connector(binding,'atlas').inspectProgress(binding.sessionId);await new Promise(resolve=>setImmediate(resolve));const op=await broker.poll(binding.id,'proof',binding.sessionId,binding.generation);assert.ok(op);const result={sessionId:binding.sessionId,generation:binding.generation,state:'running',canFollowUp:true};await broker.result(binding.id,'proof',binding.sessionId,binding.generation,op.id,result);await pending;assert.equal(receipts.size,10000);assert.equal(receipts.has('fixture-0'),false);const saved=receipts.get(op.id)!;saved.expires=0;receipts.delete(op.id);receipts.set(op.id,saved);await assert.rejects(broker.result(binding.id,'proof',binding.sessionId,binding.generation,op.id,result));
});

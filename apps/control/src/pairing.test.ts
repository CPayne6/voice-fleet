import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { PairingStore } from './pairing';
import { createPairingControllers } from './pairing-controller';

test('pairing requires owner approval and single-use device claim, scoped generation and revocation', async () => {
  const db = new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const owner=new PairingStore(db,'issuer','owner');
    const other=new PairingStore(db,'issuer','other');
    const proof=randomBytes(32).toString('base64url');
    await assert.rejects(owner.start({displayName:'Invalid name',sessionId:'opaque-session',generation:'provider-generation',proof}));
    const request=await owner.start({displayName:'untrusted-agent',sessionId:'opaque-session',generation:'provider-generation',proof});
    const stored=await db.query<{code_hash:string;proof_hash:string}>('SELECT code_hash,proof_hash FROM identity.pairings WHERE id=$1',[request.id]);
    assert.notEqual(stored.rows[0].code_hash,request.code);
    assert.notEqual(stored.rows[0].proof_hash,proof);
    await assert.rejects(owner.claim(request.id,proof));
    await assert.rejects(other.preview(request.code));
    const preview=await owner.preview(request.code);
    assert.equal(preview.displayName,'untrusted-agent');
    assert.equal(preview.generation,'provider-generation');
    await owner.approve(request.id,'read');
    await assert.rejects(owner.claim(request.id,randomBytes(32).toString('base64url')));
    const claimed=await owner.claim(request.id,proof);
    assert.deepEqual(claimed,{id:request.id,sessionId:'opaque-session',generation:'provider-generation',grant:'read'});
    await assert.rejects(owner.claim(request.id,proof));
    assert.equal((await owner.authorize(request.id,proof,'opaque-session','provider-generation'))?.grant,'read');
    assert.equal(await owner.authorize(request.id,proof,'opaque-session','different'),null);
    assert.equal(await other.authorize(request.id,proof,'opaque-session','provider-generation'),null);
    await owner.revoke(request.id);
    assert.equal(await owner.authorize(request.id,proof,'opaque-session','provider-generation'),null);
    assert.equal(JSON.stringify(await owner.list()).includes(proof),false);
  } finally { await db.close(); }
});

test('pairing expiry and guessing limits fail closed', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const store=new PairingStore(db,'issuer','owner');
    const req=await store.start({displayName:'agent',sessionId:'session',generation:'generation',proof:randomBytes(32).toString('base64url')});
    await db.query("UPDATE identity.pairings SET expires_at=now()-interval '1 second' WHERE id=$1",[req.id]);
    await assert.rejects(store.preview(req.code));
    await assert.rejects(store.approve(req.id,'followup'));
    for(let i=0;i<4;i++) await assert.rejects(store.preview('bad'));
    await assert.rejects(store.preview('bad'),{status:429});
  } finally { await db.close(); }
});

test('pairing controllers require independent owner and agent guards', async () => {
  let ownerCalls=0, agentCalls=0;
  const fake={list:async()=>[],start:async()=>({id:'example'})} as unknown as PairingStore;
  const {OwnerPairingController,AgentPairingController}=createPairingControllers(fake,async()=>{ownerCalls++;throw Error('denied');},async()=>{agentCalls++;throw Error('denied');});
  await assert.rejects(new OwnerPairingController().list({} as never));
  await assert.rejects(new AgentPairingController().start({} as never,{} as never));
  assert.equal(ownerCalls,1); assert.equal(agentCalls,1);
});

test('active bindings remain visible despite many pending and revoked records', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const store=new PairingStore(db,'issuer','owner');
    const proof=randomBytes(32).toString('base64url');
    const item=await store.start({displayName:'agent',sessionId:'session',generation:'generation',proof});
    assert.equal((await store.preview(item.code.replaceAll('-',' '))).id,item.id);
    await store.approve(item.id,'read');
    await store.claim(item.id,proof);
    await db.query(`INSERT INTO identity.pairings(issuer,subject,display_name,session_id,generation,code_hash,proof_hash,status,expires_at)
      SELECT 'issuer','owner','noise','session','generation',md5(n::text),md5(n::text),'pending',now()+interval '1 hour' FROM generate_series(1,120) n`);
    const list=await store.list();
    assert.equal(list.length,1);
    assert.equal(list[0].id,item.id);
    assert.equal(JSON.stringify(list).includes(proof),false);
    await store.revoke(item.id);
    assert.deepEqual(await store.list(),[]);
  } finally {await db.close();}
});

test('concurrent claims have exactly one winner', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const store=new PairingStore(db,'issuer','owner');
    const proof=randomBytes(32).toString('base64url');
    const item=await store.start({displayName:'agent',sessionId:'session',generation:'generation',proof});
    await store.approve(item.id,'followup');
    const claims=await Promise.allSettled([store.claim(item.id,proof),store.claim(item.id,proof)]);
    assert.equal(claims.filter(result=>result.status==='fulfilled').length,1);
  } finally {await db.close();}
});

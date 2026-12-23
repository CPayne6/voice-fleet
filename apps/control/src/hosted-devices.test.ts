import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { HostedDevices } from './hosted-devices';

test('hosted group approval is previewed, single-use and scoped to issuer and subject', async () => {
  const db=new PGlite();
  try {
    await migrate(sql=>db.exec(sql));
    const service=new HostedDevices(db,'https://owner.example.invalid');
    const alice={issuer:'https://issuer.example',subject:'alice'}, bob={...alice,subject:'bob'}, foreign={issuer:'https://other.example',subject:'alice'};
    const proof=randomBytes(32).toString('base64url');
    const bindings=[{provider:'claude' as const,displayName:'atlas',sessionId:'session-a',generation:'g1'},{provider:'codex' as const,displayName:'web',sessionId:'session-b',generation:'g2'}];
    const pending=await service.start({proof,bindings});
    assert.ok(pending.verificationUri.startsWith('https://owner.example.invalid/device?code='));
    assert.ok(!pending.verificationUri.includes(proof));
    await assert.rejects(service.approve(alice,pending.id,'read'));
    const preview=await service.preview(alice,pending.code);
    assert.deepEqual(preview.bindings,bindings);
    await assert.rejects(service.approve(bob,pending.id,'read'));
    await service.approve(alice,pending.id,'followup');
    await assert.rejects(service.approve(bob,pending.id,'read'));
    await assert.rejects(service.claim(pending.id,randomBytes(32).toString('base64url')));
    const claimed=await service.claim(pending.id,proof);
    assert.equal(claimed.bindings.length,2);
    assert.ok(claimed.bindings.every(item=>item.grant==='followup'));
    assert.deepEqual(await service.claim(pending.id,proof),claimed);
    assert.equal((await service.list(alice)).length,2);
    assert.deepEqual(await service.list(bob),[]); assert.deepEqual(await service.list(foreign),[]);
    const a=claimed.bindings.find(item=>item.sessionId==='session-a')!;
    assert.deepEqual((await service.authorize(pending.id,a.id,proof,'session-a','g1'))?.owner,alice);
    assert.equal(await service.authorize(pending.id,a.id,proof,'session-a','wrong'),null);
    await assert.rejects(service.revoke(bob,pending.id,a.id));
    await service.revoke(alice,pending.id,a.id);
    assert.equal(await service.authorize(pending.id,a.id,proof,'session-a','g1'),null);
    assert.equal((await service.list(alice)).length,1);
    assert.deepEqual((await service.claim(pending.id,proof)).bindings.map(item=>item.id),claimed.bindings.filter(item=>item.id!==a.id).map(item=>item.id));
    await service.revokeDevice(alice,pending.id);
    assert.deepEqual(await service.list(alice),[]);
    assert.equal((await service.poll(pending.id,proof)).status,'revoked');
    await assert.rejects(service.claim(pending.id,proof));
  } finally {await db.close();}
});

test('hosted invalid descriptors, expiry and unrelated proof fail closed', async()=>{
  const db=new PGlite(); try {
    await migrate(sql=>db.exec(sql)); const store=new HostedDevices(db,'https://owner.example.invalid');
    const proof=randomBytes(32).toString('base64url');
    const descriptor={provider:'codex' as const,displayName:'agent',sessionId:'s',generation:'g'};
    await assert.rejects(store.start({proof,bindings:[descriptor,descriptor]}));
    const item=await store.start({proof,bindings:[descriptor]});
    await assert.rejects(store.poll(item.id,randomBytes(32).toString('base64url')));
    await db.query("UPDATE identity.hosted_devices SET expires_at=now()-interval '1 second' WHERE id=$1",[item.id]);
    assert.equal((await store.poll(item.id,proof)).status,'expired');
    await assert.rejects(store.preview({issuer:'i',subject:'a'},item.code));
  } finally {await db.close();}
});

test('competing owners cannot both approve the same immutable group', async()=>{
  const db=new PGlite(); try {
    await migrate(sql=>db.exec(sql)); const store=new HostedDevices(db,'https://owner.example.invalid');
    const proof=randomBytes(32).toString('base64url');
    const item=await store.start({proof,bindings:[{provider:'claude',displayName:'atlas',sessionId:'s',generation:'g'}]});
    const one={issuer:'issuer',subject:'one'},two={issuer:'issuer',subject:'two'};
    await store.preview(one,item.code); await store.preview(two,item.code);
    const results=await Promise.allSettled([store.approve(one,item.id,'read'),store.approve(two,item.id,'followup')]);
    assert.equal(results.filter(value=>value.status==='fulfilled').length,1);
    const claimed=await store.claim(item.id,proof); assert.equal(claimed.bindings.length,1);
    assert.equal((await store.list(one)).length+(await store.list(two)).length,1);
  } finally {await db.close();}
});

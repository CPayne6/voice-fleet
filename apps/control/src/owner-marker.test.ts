import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from './main';
import { migrate } from './database';
import { JobStore } from './jobs';
import { VoiceRoom } from './voice-room';
import { ownerMarker } from './owner-marker';

test('verified issuer and subject give a stable account marker across token renewal and isolate switches', async t => {
  const oldTeam=process.env.CF_ACCESS_TEAM, oldEmail=process.env.CF_ACCESS_OWNER;
  process.env.CF_ACCESS_TEAM='fixture'; process.env.CF_ACCESS_OWNER='owner@example.invalid';
  const issue=t.mock.method(VoiceRoom.prototype,'issue',async()=>({url:'wss://voice.invalid',token:'fixture',readyProbe:true,expiresAt:Date.now()+60000}));
  const db=new PGlite(); let app:Awaited<ReturnType<typeof createApp>>['app']|undefined, io:Awaited<ReturnType<typeof createApp>>['io']|undefined;
  try {
    await migrate(sql=>db.exec(sql));
    const assertion=(tag:string)=>'fixture.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+60,tag})).toString('base64url')+'.unused';
    const first=assertion('first'),renewed=assertion('renewed'),other=assertion('other');
    const verify=async (token:string) => { if(token===first||token===renewed) return 'subject-a'; if(token===other) return 'subject-b'; throw Error('invalid'); };
    ({app,io}=await createApp(new JobStore(db),verify,'disabled',undefined,undefined,db));
    await app.listen(0,'127.0.0.1'); const base=await app.getUrl();
    async function get(path:string,token:string,post=false) {
      const response=await fetch(base+path,{method:post?'POST':'GET',headers:{'Cf-Access-Jwt-Assertion':token,...(post?{'content-type':'application/json'}:{})},...(post?{body:'{}'}:{})});
      assert.equal(response.status,post?201:200); return await response.json() as {ownerMarker:string};
    }
    const a=await get('/api/account',first), b=await get('/api/account',renewed), c=await get('/api/account',other);
    const call=await get('/api/voice/token',renewed,true);
    assert.equal(a.ownerMarker,b.ownerMarker); assert.equal(call.ownerMarker,a.ownerMarker);
    assert.notEqual(c.ownerMarker,a.ownerMarker);
    assert.notEqual(ownerMarker('https://other.cloudflareaccess.com','subject-a'),a.ownerMarker);
    assert.match(a.ownerMarker,/^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(a).includes('subject-a'),false);
    assert.equal((await fetch(base+'/api/account')).status,401);
    assert.equal((await fetch(base+'/api/account',{headers:{'Cf-Access-Jwt-Assertion':'bad'}})).status,401);
    assert.equal(issue.mock.callCount(),1);
  } finally {
    await io?.close(); await app?.close(); await db.close();
    if(oldTeam===undefined) delete process.env.CF_ACCESS_TEAM; else process.env.CF_ACCESS_TEAM=oldTeam;
    if(oldEmail===undefined) delete process.env.CF_ACCESS_OWNER; else process.env.CF_ACCESS_OWNER=oldEmail;
  }
});

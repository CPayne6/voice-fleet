import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from './database';
import { JobStore } from './jobs';
import { createApp } from './main';
import { handleTranscript } from '@fleet/voice/dist/commands';
const { transport, execute } = require('../../../examples/paired-agent/agent.cjs');

// Synthetic identities and local loopback only: no LiveKit, microphone or provider.
test('paired voice routes target the right agent, enforce read grant and revoke', async () => {
  const before={team:process.env.CF_ACCESS_TEAM,owner:process.env.FLEET_PLUGIN_OWNER_SUB};
  process.env.CF_ACCESS_TEAM='fixture'; process.env.FLEET_PLUGIN_OWNER_SUB='owner';
  const db=new PGlite();
  let app:Awaited<ReturnType<typeof createApp>>['app'] | undefined;
  let io:Awaited<ReturnType<typeof createApp>>['io'] | undefined;
  let running=true;
  const loops:Promise<void>[]=[];
  try {
    await migrate(sql=>db.exec(sql));
    const verifyOwner=async (token:string) => { if(token!=='owner-fixture') throw Error('denied'); return 'owner'; };
    const verifyAgent=async (token:string) => { if(token!=='agent-fixture') throw Error('denied'); };
    const created=await createApp(new JobStore(db),verifyOwner,'disabled',undefined,undefined,db,verifyAgent);
    app=created.app; io=created.io;
    await app.listen(0,'127.0.0.1');
    const base=await app.getUrl();
    const post=(url:string,body:unknown,token:string,proof?:string)=>fetch(base+url,{method:'POST',headers:{'content-type':'application/json','Cf-Access-Jwt-Assertion':token,...(proof?{authorization:'Bearer '+proof}:{})},body:JSON.stringify(body)});
    const requestAgent = transport({origin:base,clientId:'fixture-id',clientSecret:'fixture-secret'}, (url:URL, init:RequestInit) => {
      const headers=new Headers(init.headers); headers.set('Cf-Access-Jwt-Assertion','agent-fixture');
      return fetch(url,{...init,headers});
    });
    async function enroll(name:string,grant:'read'|'followup') {
      const proof=randomBytes(32).toString('base64url');
      const pending=await requestAgent('/api/pairing/start',{displayName:name,sessionId:name+'-session',generation:name+'-generation',proof}) as {id:string;code:string};
      assert.equal((await post('/api/pairing/preview',{code:pending.code},'agent-fixture')).status,401);
      const preview=await post('/api/pairing/preview',{code:pending.code},'owner-fixture'); assert.equal(preview.status,201);
      assert.equal((await post(`/api/pairing/${pending.id}/approve`,{grant},'owner-fixture')).status,204);
      const binding=await requestAgent('/api/pairing/'+pending.id+'/claim',{proof});
      assert.equal(binding.grant,grant);
      return {id:pending.id,proof,sessionId:name+'-session',generation:name+'-generation',grant};
    }
    const alpha=await enroll('alpha','followup');
    const beta=await enroll('beta','read');
    const writes:string[]=[];
    function agent(item:typeof alpha) {
      loops.push((async()=>{
        while(running) {
          let request: any;
          try { ({request}=await requestAgent('/api/paired/'+item.id+'/poll',{sessionId:item.sessionId,generation:item.generation},item.proof)); }
          catch { await sleep(20); continue; }
          if(request) {
            const provider={
              snapshot:async()=>({sessionId:item.sessionId,generation:item.generation,state:'running',canFollowUp:true,summary:'Fixture progress'}),
              acceptIfGeneration:async (input:{message:string;idempotencyKey:string}) => {
                writes.push(item.sessionId+':'+input.message);
                return {kind:'accepted',sessionId:item.sessionId,generation:item.generation,idempotencyKey:input.idempotencyKey,requestId:'fixture-receipt',response:'Fixture response'};
              }
            };
            const result=await execute(item,request,provider);
            await requestAgent('/api/paired/'+item.id+'/result',{sessionId:item.sessionId,generation:item.generation,requestId:request.id,result},item.proof);
          } else await sleep(15);
        }
      })());
    }
    agent(alpha); agent(beta);
    const voice=created.voice!;
    const controls=voice['connectorVoiceControls']();
    const send=(name:string)=>handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text:'tell session '+name+' on paired to check the tests'})),{...controls,status:async()=>'',queue:async()=>{throw Error('must not queue');}});
    const ask=(text:string)=>handleTranscript(new TextEncoder().encode(JSON.stringify({type:'transcript',text})),{...controls,status:async()=>'',queue:async()=>{throw Error('must not queue');}});
    assert.match((await ask('list sessions on paired')) ?? '',/alpha.*beta/);
    assert.match((await ask('check session alpha on paired')) ?? '',/Fixture progress/);
    assert.equal(await send('alpha'),'Response from alpha on paired: Fixture response');
    assert.equal(await send('beta'),'Follow-ups are disabled for beta on paired.');
    assert.deepEqual(writes,['alpha-session:check the tests']);
    const duplicate=await enroll('alpha','read');
    assert.match((await send('alpha')) ?? '',/No session named alpha|ambiguous/i);
    assert.deepEqual(writes,['alpha-session:check the tests']);
    assert.equal((await post(`/api/pairing/${duplicate.id}/revoke`,{},'owner-fixture')).status,204);
    assert.equal((await post(`/api/pairing/${alpha.id}/revoke`,{},'owner-fixture')).status,204);
    assert.equal((await post(`/api/paired/${alpha.id}/poll`,{sessionId:alpha.sessionId,generation:alpha.generation},'agent-fixture',alpha.proof)).status,401);
    assert.match((await send('alpha')) ?? '',/No session named alpha/);
    const list=await fetch(base+'/api/pairing',{headers:{'Cf-Access-Jwt-Assertion':'owner-fixture'}});
    const body=await list.text(); assert.ok(!body.includes(alpha.proof) && !body.includes(beta.proof));
  } finally {
    running=false; await Promise.allSettled(loops); await io?.close(); await app?.close(); await db.close();
    if(before.team===undefined) delete process.env.CF_ACCESS_TEAM; else process.env.CF_ACCESS_TEAM=before.team;
    if(before.owner===undefined) delete process.env.FLEET_PLUGIN_OWNER_SUB; else process.env.FLEET_PLUGIN_OWNER_SUB=before.owner;
  }
});

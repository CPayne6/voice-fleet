import test from 'node:test';
import assert from 'node:assert/strict';
import type { Socket } from 'socket.io-client';

function once(socket: Socket, event: string) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Missing ' + event)), 5000);
    socket.once(event, () => { clearTimeout(timer); resolve(); });
  });
}
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { io } from 'socket.io-client';
import { createApp } from './main';
import { JobStore } from './jobs';
import { migrate } from './database';

test('authenticated clients converge after reconnect and database restart', {timeout:30000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-test-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const token = 'test.' + Buffer.from(JSON.stringify({exp: Date.now()/1000+60})).toString('base64url') + '.fixture';
  const headers = {'cf-access-jwt-assertion': token,'content-type':'application/json'};
  const verify = async (value:string) => {
    if (value !== token) throw Error();
    return 'owner';
  };
  for (const restart of [false,true]) {
    const db = new PGlite(dir);
    await migrate(sql => db.exec(sql));
    const {app,io:live} = await createApp(new JobStore(db),verify);
    await app.listen(0,'127.0.0.1');
    const url = await app.getUrl();
    const path = url + '/api/jobs';
    const socket = (auth:boolean) => io(url,{extraHeaders:auth?headers:{},transports:['websocket'],reconnection:false});
    const a = socket(true), b = socket(true), denied = socket(false);
    const post = (suffix:string,body:unknown) => fetch(path+suffix,{method:'POST',headers,body:JSON.stringify(body)});
    try {
      await Promise.all([once(a,'connect'),once(b,'connect'),once(denied,'connect_error')]);
      assert.equal((await fetch(path)).status,401);
      const list = async () => (await fetch(path,{headers})).json();
      if (!restart) {
        const updates = Promise.all([once(a,'jobs:changed'),once(b,'jobs:changed')]);
        const body = {requestId:'first',goal:'verify layout'};
        const result = await post('',body);
        assert.equal(result.status,201);
        await updates;
        const job = await result.json();
        assert.equal((await (await post('',body)).json()).id,job.id);
        assert.equal((await post('',{...body,goal:'different'})).status,409);
        b.disconnect();
        assert.equal((await post('/'+job.id+'/cancel',{})).status,201);
        b.connect();
        await once(b,'connect');
      }
      const jobs = await list();
      assert.equal(jobs.length,1);
      assert.equal(jobs[0].status,'cancelled');
      const events = await (await fetch(path+'/'+jobs[0].id+'/events',{headers})).json();
      assert.deepEqual(events.map((e:{kind:string})=>e.kind),['queued','cancelled']);
    } finally {
      for (const s of [a,b,denied]) s.disconnect();
      await live.close();
      await app.close();
      await db.close();
    }
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from './main';
import { JobStore } from './jobs';
import { migrate } from './database';
import { VoiceRoom } from './voice-room';

test('voice token API ignores both legacy and absent turn-mode settings', async t => {
  const requests: unknown[][] = [];
  t.mock.method(VoiceRoom.prototype, 'issue', async (...args: unknown[]) => {
    requests.push(args);
    return {url:'wss://example.invalid', token:'fixture-token', expiresAt:0, readyProbe:true};
  });
  const db = new PGlite();
  await migrate(sql => db.exec(sql));
  const {app, io} = await createApp(new JobStore(db));
  try {
    await app.listen(0, '127.0.0.1');
    const endpoint = await app.getUrl()+'/api/voice/token';
    for (const body of [undefined, '{}', '{"tapOnly":false}', '{"tapOnly":true}']) {
      const response = await fetch(endpoint, {method:'POST', headers:{'Content-Type':'application/json'}, body});
      assert.equal(response.status, 201);
      assert.equal((await response.json() as {token:string}).token, 'fixture-token');
    }
    assert.deepEqual(requests, [[undefined],[undefined],[undefined],[undefined]]);
  } finally {
    await io.close();
    await app.close();
    await db.close();
  }
});

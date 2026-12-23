const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

test('phone reply SQL limits history, isolates origins and sorts newest first', () => {
  const source = readFileSync(join(__dirname,'FleetCall.kt'),'utf8');
  const statements = [...source.matchAll(/db\.(?:execSQL|rawQuery)\("([^"]+)"/g)].map(m=>m[1]);
  const sql = prefix => statements.find(s=>s.startsWith(prefix));
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(sql('CREATE TABLE IF NOT EXISTS replies_v2'));
    const add = db.prepare(sql('INSERT INTO replies_v2'));
    const trim = db.prepare(sql('DELETE FROM replies_v2'));
    const list = db.prepare(sql('SELECT received,body'));
    for (let n=0;n<35;n++) {
      add.run('https://a.test','owner-a', n,'reply '+n);
      trim.run();
    }
    assert.equal(list.all('https://a.test','owner-a').length,30);
    assert.equal(list.all('https://a.test','owner-a').at(-1).body,'reply 5');
    add.run('https://b.test','owner-b',36,"another server's reply");
    trim.run();
    assert.equal(list.all('https://a.test','owner-a').length,29);
    assert.equal(list.all('https://a.test','owner-a')[0].body,'reply 34');
    assert.equal(list.all('https://b.test','owner-b').length,1);
    assert.equal(list.all('https://a.test','owner-b').length,0);
  } finally {db.close();}
});

test('native voice token request sends the configured origin', () => {
  const source = readFileSync(join(__dirname, 'FleetCall.kt'), 'utf8');
  const start = source.indexOf('private suspend fun runCall(');
  const request = source.slice(start, source.indexOf('val session = LiveKit.create', start));
  assert.match(request, /URL\(origin \+ "\/api\/voice\/token"\)/);
  assert.match(request, /setRequestProperty\("Origin", origin\)/);
  assert.match(request, /setRequestProperty\("Content-Type", "application\/json"\)/);
});

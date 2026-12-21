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
    db.exec(sql('CREATE TABLE IF NOT EXISTS replies'));
    const add = db.prepare(sql('INSERT INTO replies'));
    const trim = db.prepare(sql('DELETE FROM replies'));
    const list = db.prepare(sql('SELECT received,body'));
    for (let n=0;n<35;n++) {
      add.run('https://a.test', n,'reply '+n);
      trim.run();
    }
    assert.equal(list.all('https://a.test').length,30);
    assert.equal(list.all('https://a.test').at(-1).body,'reply 5');
    add.run('https://b.test',36,"another server's reply");
    trim.run();
    assert.equal(list.all('https://a.test').length,29);
    assert.equal(list.all('https://a.test')[0].body,'reply 34');
    assert.equal(list.all('https://b.test').length,1);
  } finally {db.close();}
});

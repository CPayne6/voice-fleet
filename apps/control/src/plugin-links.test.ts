import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { migrate } from './database';
import { PluginLinks } from './plugin-links';

const issuer = 'https://issuer.example.invalid';
const first = 'a'.repeat(64);
const second = 'b'.repeat(64);

test('links and revocation survive restart and scope exactly to issuer, subject and name', async t => {
  let db = new PGlite();
  t.after(() => db.close());
  await migrate(sql => db.exec(sql));
  const alice = new PluginLinks(db, issuer, 'Alice');
  const otherSubject = new PluginLinks(db, issuer, 'alice');
  const otherIssuer = new PluginLinks(db, issuer + '/', 'Alice');
  assert.deepEqual(await alice.active(), new Map());
  for (const owner of [alice, otherSubject, otherIssuer]) await owner.link('work', first);
  await alice.link('work', second);
  await alice.link('work', second);
  await alice.link('build-1', first);
  assert.deepEqual(await alice.active(), new Map([['work', second], ['build-1', first]]));
  await alice.unlink('work');
  await alice.unlink('work');

  const snapshot = await db.dumpDataDir();
  await db.close();
  db = new PGlite({ loadDataDir: snapshot });
  await migrate(sql => db.exec(sql));
  const restored = new PluginLinks(db, issuer, 'Alice');
  assert.deepEqual(await restored.active(), new Map([['build-1', first]]));
  assert.deepEqual(await new PluginLinks(db, issuer, 'alice').active(), new Map([['work', first]]));
  assert.deepEqual(await new PluginLinks(db, issuer + '/', 'Alice').active(), new Map([['work', first]]));
  await new PluginLinks(db, issuer, 'Alice').unlink('build-1');
  assert.deepEqual(await restored.active(), new Map());
});

test('invalid identity, name or digest cannot change an approved scope', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await migrate(sql => db.exec(sql));
  for (const invalid of ['', ' ', '\u0000', '\ud800']) {
    assert.throws(() => new PluginLinks(db, invalid, 'Alice'));
    assert.throws(() => new PluginLinks(db, issuer, invalid));
  }
  const links = new PluginLinks(db, issuer, 'Alice');
  await links.link('work', first);
  for (const name of ['', '-work', 'Work', 'two--names', 'x'.repeat(33), 'work\n']) {
    await assert.rejects(links.link(name, second));
    await assert.rejects(links.unlink(name));
  }
  for (const binding of ['private-token', first.toUpperCase(), first.slice(1), first + '0']) {
    await assert.rejects(links.link('work', binding));
  }
  for (const [name, binding] of [['Bad', first], ['work', 'not-a-digest']]) {
    await assert.rejects(db.query('UPDATE identity.plugin_links SET name=$1, binding=$2', [name, binding]),
      { code: '23514' });
  }
  assert.deepEqual(await links.active(), new Map([['work', first]]));
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {mkdtempSync, copyFileSync, writeFileSync, rmSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');

test('dev Chrome launches only validated owner or fallback setup links with the profile and certificate pin', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-dev-browser-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const browser = join(dir, 'dev-browser.cjs');
  copyFileSync(join(__dirname, 'dev-browser.cjs'), browser);
  writeFileSync(join(dir, 'dev-browser.json'), JSON.stringify({chrome:'chrome', profile:dir, spki:'fixture', ownerOrigin:'https://127.0.0.1:5001'}));
  const {open} = require(browser);
  const setup = 'http://127.0.0.1:51232/setup/' + 'a'.repeat(43);
  const owner = 'https://127.0.0.1:5001/device?code='+'a'.repeat(8)+'-bbbbbbbb-cccccccc-dddddddd';
  let calls = 0;
  function launch(command, args) {
    calls++;
    assert.equal(command, 'chrome');
    assert.equal(args.at(-1), calls === 1 ? owner : setup);
    assert.ok(args.includes('--user-data-dir=' + dir));
    assert.ok(args.includes('--ignore-certificate-errors-spki-list=fixture'));
    assert.ok(!args.includes('--ignore-certificate-errors'));
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit('spawn'));
    return child;
  }
  await open(owner, 'owner', launch);
  for (const link of [owner + '#', owner + '?bad', owner + '&code=bad', owner.slice(0,-1), owner.replace('5001','5002'), owner.replace('https:', 'http:'), owner.replace('127.', 'user@127.'), owner.replace('/device','/admin')])
    assert.throws(() => open(link, 'owner', launch));
  assert.equal(calls, 1);
  await open(setup, 'setup', launch);
  assert.throws(() => open(setup, 'owner', launch));
  for (const url of [setup + '?bad', setup + '#bad', setup.slice(0,-1), setup.replace('127.0.0.1', 'example.com'), setup.replace('/setup/', '/device/')])
    assert.throws(() => open(url, 'setup', launch));
  assert.equal(calls, 2);
});

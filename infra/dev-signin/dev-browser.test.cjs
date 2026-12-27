'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {mkdtempSync, copyFileSync, writeFileSync, rmSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');

test('dev Chrome launches only the initial loopback setup with the profile and certificate pin', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-dev-browser-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const browser = join(dir, 'dev-browser.cjs');
  copyFileSync(join(__dirname, 'dev-browser.cjs'), browser);
  writeFileSync(join(dir, 'dev-browser.json'), JSON.stringify({chrome:'chrome', profile:dir, spki:'fixture'}));
  const {open} = require(browser);
  const setup = 'http://127.0.0.1:51232/setup/' + 'a'.repeat(43);
  let calls = 0;
  function launch(command, args) {
    calls++;
    assert.equal(command, 'chrome');
    assert.equal(args.at(-1), setup);
    assert.ok(args.includes('--user-data-dir=' + dir));
    assert.ok(args.includes('--ignore-certificate-errors-spki-list=fixture'));
    assert.ok(!args.includes('--ignore-certificate-errors'));
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit('spawn'));
    return child;
  }
  await open(setup, 'setup', launch);
  assert.throws(() => open(setup, 'owner', launch));
  for (const url of [setup + '?bad', setup + '#bad', setup.slice(0,-1), setup.replace('127.0.0.1', 'example.com'), setup.replace('/setup/', '/device/')])
    assert.throws(() => open(url, 'setup', launch));
  assert.equal(calls, 1);
});

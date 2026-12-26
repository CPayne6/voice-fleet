'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { requestSetup } = require('./plugin-setup.cjs');

test('explicit review and confirmation return the canonical local project', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-setup-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  let base;
  const setup = requestSetup({ provider:'codex', openBrowser: async url => {
    base = new URL(url);
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(await page.text(), /new Fleet-managed session/i);
    const body = new URLSearchParams({ deviceOrigin:'https://device.invalid', ownerOrigin:'https://owner.invalid', workspace:dir, alias:'atlas', action:'confirm' });
    const send = (data, extra = {}) => fetch(url, {method:'POST', headers:{origin:base.origin,'content-type':'application/x-www-form-urlencoded',...extra},body:data});
    assert.equal((await send(body)).status, 400, 'confirmation requires a review');
    body.set('action', 'review');
    assert.equal((await send(body, {origin:'https://evil.invalid'})).status, 403);
    const review = await send(body);
    assert.equal(review.status, 200);
    assert.match(await review.text(), /Share bounded answers: <strong>Off/);
    const invalidReview = new URLSearchParams(body); invalidReview.set('alias', 'bad--alias');
    assert.equal((await send(invalidReview)).status, 400);
    body.set('action', 'confirm');
    assert.equal((await send(body)).status, 400, 'invalid new review invalidates previous review');
    body.set('action', 'review'); assert.equal((await send(body)).status, 200);
    body.set('action', 'confirm');
    const changed = new URLSearchParams(body); changed.set('alias','other');
    assert.equal((await send(changed)).status, 400);
    assert.equal((await send(body)).status, 200);
  }});
  assert.deepEqual(await setup, { provider:'codex', deviceOrigin:'https://device.invalid', ownerOrigin:'https://owner.invalid', workspace:fs.realpathSync(dir), alias:'atlas', shareAnswers:false });
  await assert.rejects(fetch(base));
});

test('malformed input and untrusted host cannot create a session', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-setup-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const abort = new AbortController();
  const setup = requestSetup({ provider:'claude', signal:abort.signal, openBrowser: async url => {
    const root = new URL(url);
    const body = new URLSearchParams({deviceOrigin:'https://same.invalid',ownerOrigin:'https://SAME.invalid/',workspace:dir,alias:'bad alias',action:'review'});
    const bad = await fetch(url,{method:'POST',headers:{origin:root.origin,'content-type':'application/x-www-form-urlencoded'},body});
    assert.equal(bad.status,400);
    const duplicate = new URLSearchParams({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid',workspace:dir,alias:'atlas',action:'review'});
    duplicate.append('alias','other');
    assert.equal((await fetch(url,{method:'POST',headers:{origin:root.origin,'content-type':'application/x-www-form-urlencoded'},body:duplicate})).status,400);
    for (const alias of ['atlas-', 'atlas--beta']) { const invalid = new URLSearchParams({deviceOrigin:'https://device.invalid',ownerOrigin:'https://owner.invalid',workspace:dir,alias,action:'review'}); assert.equal((await fetch(url,{method:'POST',headers:{origin:root.origin,'content-type':'application/x-www-form-urlencoded'},body:invalid})).status,400); }
    const status = await new Promise((resolve,reject) => { const req=require('node:http').get({hostname:'127.0.0.1',port:root.port,path:root.pathname,headers:{host:'localhost:'+root.port}},r=>{r.resume();resolve(r.statusCode)});req.on('error',reject); });
    assert.equal(status,403);
    abort.abort();
  }});
  await assert.rejects(setup, /cancelled/);
});

test('cancelled and invalid setup requests never launch a browser', async () => {
  const abort = new AbortController(); abort.abort();
  let opened = false;
  await assert.rejects(requestSetup({provider:'claude',signal:abort.signal,openBrowser:()=>{opened=true;}}), /cancelled/);
  await assert.rejects(requestSetup({provider:'other',openBrowser:()=>{opened=true;}}), /Invalid/);
  assert.equal(opened,false);
});

'use strict';
const {spawn} = require('node:child_process');
function open(url, kind, launch = spawn) {
  const u = new URL(url);
  const {chrome, profile, spki, ownerOrigin} = require('./dev-browser.json');
  const setup = kind === 'setup' && /^http:\/\/127\.0\.0\.1:\d+\/setup\/[A-Za-z0-9_-]{43}$/.test(url);
  const owner = kind === 'owner' && u.protocol === 'https:' && u.hostname === '127.0.0.1' &&
    u.origin === ownerOrigin && !u.username && !u.password && u.pathname === '/device' &&
    /^\?code=[a-f0-9]{8}(?:-[a-f0-9]{8}){3}$/.test(u.search) && !url.includes('#');
  if (!u.port || u.href !== url || !(setup || owner)) throw Error('Invalid development link');
  return new Promise((resolve, reject) => {
    const child = launch(chrome, [
      '--user-data-dir=' + profile,
      '--ignore-certificate-errors-spki-list=' + spki,
      '--no-first-run', '--no-default-browser-check', u.href
    ], {stdio:'ignore', windowsHide:true});
    child.once('error', () => reject(Error('Browser unavailable')));
    child.once('spawn', () => {child.unref(); resolve();});
  });
}
module.exports = {open};

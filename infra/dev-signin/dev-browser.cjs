'use strict';
const {spawn} = require('node:child_process');
function open(url, kind, launch = spawn) {
  const u = new URL(url);
  if (kind !== 'setup' || !u.port || !/^http:\/\/127\.0\.0\.1:\d+\/setup\/[A-Za-z0-9_-]{43}$/.test(url) || u.href !== url)
    throw Error('Invalid setup URL');
  const {chrome, profile, spki} = require('./dev-browser.json');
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

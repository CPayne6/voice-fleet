'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');

const routes = {
  '/v1/responses': { host: 'api.openai.com', secret: '/run/secrets/openai_key', header: 'authorization' },
  '/v1/messages': { host: 'api.anthropic.com', secret: '/run/secrets/anthropic_key', header: 'x-api-key' },
  '/v1/messages/count_tokens': { host: 'api.anthropic.com', secret: '/run/secrets/anthropic_key', header: 'x-api-key' },
};
const maxBytes = 8 * 1024 * 1024;
const readFile = path => fs.readFileSync(path, 'utf8');
function keyFor(route, read) {
  const key = read(route.secret).trim();
  if (!/^[!-~]+$/.test(key)) throw Error('Unavailable provider key');
  return key;
}
function checkKeys(env, read = readFile) {
  const required = [];
  if (env.REQUIRE_OPENAI === '1') required.push(routes['/v1/responses']);
  if (env.REQUIRE_ANTHROPIC === '1') required.push(routes['/v1/messages']);
  if (!required.length) return false;
  try { return required.every(route => !!keyFor(route, read)); }
  catch { return false; }
}
function createGateway({ request = https.request, readSecret = path => fs.readFileSync(path, 'utf8') } = {}) {
return http.createServer((req, res) => {
  const route = routes[req.url] || (req.url === '/v1/messages?beta=true' ? routes['/v1/messages'] : undefined);
  if (req.method !== 'POST' || !route) { res.writeHead(404).end(); return; }
  if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) { res.writeHead(415).end(); return; }
  const length = Number(req.headers['content-length']);
  if (Number.isFinite(length) && length > maxBytes) { res.writeHead(413).end(); req.resume(); return; }
  let key;
  try { key = keyFor(route, readSecret); }
  catch { res.writeHead(503).end(); req.resume(); return; }
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  headers[route.header] = route.header === 'authorization' ? `Bearer ${key}` : key;
  if (route.host === 'api.anthropic.com') headers['anthropic-version'] = '2023-06-01';
  const upstream = request({ hostname: route.host, path: req.url, method: 'POST', headers, timeout: 120000 }, response => {
    if (response.statusCode >= 300 && response.statusCode < 400) { response.resume(); res.writeHead(502).end(); return; }
    const output = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    if (response.headers['content-type']) output['content-type'] = response.headers['content-type'];
    res.writeHead(response.statusCode || 502, output);
    response.pipe(res);
  });
  upstream.on('timeout', () => upstream.destroy());
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  let received = 0;
  req.on('data', chunk => { received += chunk.length; if (received > maxBytes) { upstream.destroy(); if (!res.headersSent) res.writeHead(413); res.end(); req.destroy(); } });
  req.on('aborted', () => upstream.destroy());
  res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
  req.pipe(upstream);
});
}
module.exports = { createGateway, checkKeys };
if (require.main === module) {
  if (!checkKeys(process.env)) {
    console.error('Configure at least one provider and check key file permissions and format.');
    process.exitCode = 1;
  } else if (!process.argv.includes('--check-keys')) createGateway().listen(8080, '0.0.0.0');
}


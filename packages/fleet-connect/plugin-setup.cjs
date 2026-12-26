'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const { origin } = require('./enroll.cjs');

const MAX_BODY = 8192;
const TIMEOUT = 5 * 60 * 1000;
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function render(title, body, nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style nonce="${nonce}">:root{color-scheme:dark;font:16px system-ui;background:#111418;color:#edf0f2}body{max-width:42rem;margin:3rem auto;padding:0 1rem}main{background:#1a2026;padding:1.5rem;border-radius:12px}label{display:block;margin:1rem 0 .35rem}input:not([type=checkbox]){box-sizing:border-box;width:100%;padding:.65rem;background:#101419;color:inherit;border:1px solid #89949d;border-radius:6px}button{margin-top:1.25rem;padding:.7rem 1rem;font:inherit;background:#a7e6c8;color:#102018;border:0;border-radius:6px;cursor:pointer}a{color:#a7e6c8} :focus-visible{outline:3px solid #ffd980;outline-offset:3px} .value{overflow-wrap:anywhere}p{line-height:1.5}</style></head><body><main><h1>${escape(title)}</h1>${body}</main></body></html>`;
}
function fields(form) {
  const names = ['deviceOrigin', 'ownerOrigin', 'workspace', 'alias', 'shareAnswers', 'action'];
  for (const key of form.keys()) if (!names.includes(key) || form.getAll(key).length !== 1) throw Error('Invalid request');
  for (const key of ['deviceOrigin', 'ownerOrigin', 'workspace', 'alias', 'action']) if (!form.has(key)) throw Error('Invalid request');
  if (form.has('shareAnswers') && form.get('shareAnswers') !== 'yes') throw Error('Invalid request');
  const device = origin(form.get('deviceOrigin')).origin, owner = origin(form.get('ownerOrigin')).origin;
  if (device === owner) throw Error('Separate Fleet origins required');
  const alias = form.get('alias');
  if (alias.length > 32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(alias)) throw Error('Invalid alias');
  const input = form.get('workspace');
  if (!path.isAbsolute(input) || /[\0\r\n]/.test(input)) throw Error('Invalid workspace');
  const workspace = fs.realpathSync(input);
  if (!fs.statSync(workspace).isDirectory()) throw Error('Invalid workspace');
  return { deviceOrigin: device, ownerOrigin: owner, workspace, alias, shareAnswers: form.has('shareAnswers') };
}

async function requestSetup({ provider, openBrowser, signal }) {
  if (!['claude', 'codex'].includes(provider) || typeof openBrowser !== 'function') throw Error('Invalid setup');
  if (signal?.aborted) throw Error('Setup cancelled');
  const token = randomBytes(32).toString('base64url'), nonce = randomBytes(16).toString('base64');
  const route = '/setup/' + token;
  let settled = false, confirming = false, reviewed, port, timer, server;
  return new Promise((resolve, reject) => {
    function finish(error, result) {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      server?.close(); server?.closeAllConnections?.();
      error ? reject(error) : resolve(result);
    }
    const abort = () => finish(Error('Setup cancelled'));
    const response = (res, status, body) => {
      res.writeHead(status, { 'content-type':'text/html; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'x-frame-options':'DENY', 'referrer-policy':'no-referrer', 'content-security-policy':`default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` });
      res.end(body);
    };
    server = http.createServer((req, res) => {
      const expected = `127.0.0.1:${port}`, localOrigin = `http://${expected}`;
      if (settled || confirming || req.headers.host !== expected || req.url !== route || (req.headers.origin && req.headers.origin !== localOrigin)) return response(res, 403, 'Unavailable');
      if (req.method === 'GET') {
        return response(res, 200, render('Connect a Fleet session', `<p>Provider: <strong>${provider === 'claude' ? 'Claude Code' : 'Codex'}</strong>. This creates a new Fleet-managed session. It does not attach an existing session or enable edits.</p><form method="post" action="${route}"><label for="device">Fleet device HTTPS origin</label><input id="device" name="deviceOrigin" type="url" required autocomplete="off"><label for="owner">Fleet owner HTTPS origin</label><input id="owner" name="ownerOrigin" type="url" required autocomplete="off"><label for="workspace">Absolute local project directory</label><input id="workspace" name="workspace" required autocomplete="off"><label for="alias">Project alias (lowercase letters, digits and hyphens)</label><input id="alias" name="alias" pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*" maxlength="32" required autocomplete="off"><label><input type="checkbox" name="shareAnswers" value="yes"> Share bounded provider answers with Fleet</label><p>Answer sharing is off unless selected. Review the details before connecting.</p><button name="action" value="review">Review connection</button></form>`, nonce));
      }
      if (req.method !== 'POST' || req.headers.origin !== localOrigin || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded' || req.headers['transfer-encoding']) return response(res, 403, 'Unavailable');
      let size = 0, chunks = [], failed = false;
      req.on('data', chunk => { size += chunk.length; if (size > MAX_BODY) { failed = true; req.destroy(); } else chunks.push(chunk); });
      req.on('error', () => {});
      req.on('end', () => {
        if (failed || settled) return;
        try {
          const form = new URLSearchParams(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)));
          const action = form.get('action');
          if (action === 'review') reviewed = undefined;
          const result = fields(form);
          if (action === 'review') {
            reviewed = JSON.stringify(result);
            const hidden = Object.entries(result).filter(([k]) => k !== 'shareAnswers').map(([k,v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`).join('') + (result.shareAnswers ? '<input type="hidden" name="shareAnswers" value="yes">' : '');
            return response(res, 200, render('Confirm this connection', `<p>New Fleet-managed ${provider === 'claude' ? 'Claude Code' : 'Codex'} session. Edits are disabled.</p><p>Device origin: <strong class="value">${escape(result.deviceOrigin)}</strong><br>Owner origin: <strong class="value">${escape(result.ownerOrigin)}</strong><br>Local project: <strong class="value">${escape(result.workspace)}</strong><br>Alias: <strong>${escape(result.alias)}</strong><br>Share bounded answers: <strong>${result.shareAnswers ? 'On' : 'Off'}</strong></p><form method="post" action="${route}">${hidden}<button name="action" value="confirm">Confirm connection</button></form><p><a href="${route}">Change details</a></p>`, nonce));
          }
          if (action !== 'confirm' || !reviewed || reviewed !== JSON.stringify(result)) throw Error('Invalid request');
          confirming = true;
          response(res, 200, render('Connection confirmed', '<p>You can close this page and return to your agent.</p>', nonce));
          res.once('finish', () => finish(null, { ...result, provider }));
        } catch { response(res, 400, render('Check your details', `<p>Enter two different HTTPS origins, an existing absolute project directory, and a valid alias.</p><p><a href="${route}">Try again</a></p>`, nonce)); }
      });
    });
    server.headersTimeout = 10000; server.requestTimeout = 15000;
    server.once('error', () => finish(Error('Setup unavailable')));
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish(Error('Setup timed out')), TIMEOUT);
    server.listen(0, '127.0.0.1', () => {
      if (settled) return;
      port = server.address().port;
      Promise.resolve().then(() => openBrowser(`http://127.0.0.1:${port}${route}`)).catch(() => finish(Error('Browser unavailable')));
    });
    if (signal?.aborted) abort();
  });
}
module.exports = { requestSetup };

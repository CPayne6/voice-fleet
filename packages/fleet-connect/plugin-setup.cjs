'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const { origin } = require('./enroll.cjs');

const MAX_BODY = 8192;
const MAX_DISCOVERY = 4096;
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

async function discover(value, fetcher, signal) {
  const device = origin(value).origin;
  const response = await fetcher(new URL('/.well-known/voice-fleet', device), { method:'GET', headers:{accept:'application/json'}, credentials:'omit', redirect:'error', cache:'no-store', signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]) });
  if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') || Number(response.headers.get('content-length') || 0) > MAX_DISCOVERY || !response.body) { void response.body?.cancel().catch(()=>{}); throw Error('Discovery unavailable'); }
  const reader=response.body.getReader();let size=0;const chunks=[];
  try { for (;;) {const item=await reader.read();if(item.done)break;size+=item.value.byteLength;if(size>MAX_DISCOVERY)throw Error('Discovery unavailable');chunks.push(item.value);} }
  catch(error) {void reader.cancel().catch(()=>{});throw error;}
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  if(!data || typeof data!=='object' || Array.isArray(data) || Object.keys(data).sort().join(',')!=='deviceOrigin,ownerOrigin' || typeof data.deviceOrigin!=='string' || typeof data.ownerOrigin!=='string') throw Error('Discovery unavailable');
  const advertised=origin(data.deviceOrigin).origin,owner=origin(data.ownerOrigin).origin;
  if(advertised!==device || owner===device) throw Error('Discovery unavailable');
  return owner;
}
function setupForm(provider, route, form, message = '', mode='managed', trustedWorkspace) {
  const value = key => escape(form?.get(key) ?? '');
  const projectLabel=mode==='existing' && provider==='codex'?'Plugin working directory (local connection metadata)':'Absolute local project directory';
  const projectNote=mode==='existing' && provider==='codex'?'This is local connection metadata only; it grants no file access and does not determine the chat workspace or tool permissions.':'';
  const intro=mode==='existing' ? 'This links the current chat. No new agent is started. Phone follow-ups are received only while this chat is waiting. This chat keeps its normal tool permissions; a phone cannot approve permissions or bypass them. The chat decides how to respond.' : 'This creates a new Fleet-managed session. Existing matching settings may reconnect a previous grant; revoke it to switch accounts. Edits are disabled.';
  return `${message ? `<p role="alert">${escape(message)}</p>` : ''}<p>Provider: <strong>${provider === 'claude' ? 'Claude Code' : 'Codex'}</strong>. ${intro}</p><form method="post" action="${route}"><label for="device">Fleet device HTTPS address</label><input id="device" name="deviceOrigin" type="url" required autocomplete="off" value="${value('deviceOrigin')}"><p>Enter the device address supplied by your Fleet operator. The sign-in address is discovered from it.</p><details${message ? ' open' : ''}><summary>Advanced: enter the sign-in address manually</summary><label for="owner">Fleet owner HTTPS address</label><input id="owner" name="ownerOrigin" type="url" autocomplete="off" value="${value('ownerOrigin')}"><p>Use this if automatic discovery is unavailable.</p></details><label for="workspace">${projectLabel}</label><p>${projectNote}</p><input id="workspace" name="workspace" required autocomplete="off" value="${escape(mode==='existing' ? trustedWorkspace : (form?.get('workspace') ?? ''))}"${mode==='existing' ? ' readonly' : ''}><label for="alias">Project alias (lowercase letters, digits and hyphens)</label><input id="alias" name="alias" pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*" maxlength="32" required autocomplete="off" value="${value('alias')}"><label><input type="checkbox" name="shareAnswers" value="yes"${form?.get('shareAnswers') === 'yes' ? ' checked' : ''}> Share bounded provider answers with Fleet</label><p>Answer sharing is off unless selected. Review the details before continuing.</p><button name="action" value="review">Review connection</button></form>`;
}

async function requestSetup({ provider, openBrowser, signal, fetcher = fetch, mode='managed', workspace }) {
  if(!['managed','existing'].includes(mode))throw Error('Invalid setup');
  let trustedWorkspace;
  if(mode==='existing'){if(typeof workspace!=='string'||!path.isAbsolute(workspace)||/[\0\r\n]/.test(workspace))throw Error('Invalid workspace');trustedWorkspace=fs.realpathSync(workspace);if(!fs.statSync(trustedWorkspace).isDirectory())throw Error('Invalid workspace');}
  if (!['claude', 'codex'].includes(provider) || typeof openBrowser !== 'function') throw Error('Invalid setup');
  if (signal?.aborted) throw Error('Setup cancelled');
  const token = randomBytes(32).toString('base64url'), nonce = randomBytes(16).toString('base64');
  const route = '/setup/' + token;
  let settled = false, confirming = false, reviewed, revision = 0, port, timer, server;
  const scope = new AbortController();
  return new Promise((resolve, reject) => {
    function finish(error, result) {
      if (settled) return;
      settled = true; scope.abort(); clearTimeout(timer); signal?.removeEventListener('abort', abort);
      server?.close(); server?.closeAllConnections?.();
      error ? reject(error) : resolve(result);
    }
    const abort = () => finish(Error('Setup cancelled'));
    const response = (res, status, body) => {
      res.writeHead(status, { 'content-type':'text/html; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'x-frame-options':'DENY', 'referrer-policy':'strict-origin', 'content-security-policy':`default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` });
      res.end(body);
    };
    server = http.createServer((req, res) => {
      const expected = `127.0.0.1:${port}`, localOrigin = `http://${expected}`;
      if (settled || confirming || req.headers.host !== expected || req.url !== route || (req.headers.origin && req.headers.origin !== localOrigin)) return response(res, 403, 'Unavailable');
      if (req.method === 'GET') {
        return response(res, 200, render('Connect a Fleet session', setupForm(provider,route,undefined,'',mode,trustedWorkspace), nonce));
      }
      if (req.method !== 'POST' || req.headers.origin !== localOrigin || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded' || req.headers['transfer-encoding']) return response(res, 403, 'Unavailable');
      let size = 0, chunks = [], failed = false;
      req.on('data', chunk => { size += chunk.length; if (size > MAX_BODY) { failed = true; req.destroy(); } else chunks.push(chunk); });
      req.on('error', () => {});
      req.on('end', async () => {
        if (failed || settled) return;
        let form, action, ticket;
        try {
          form = new URLSearchParams(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)));
          action = form.get('action');
          if (action === 'review') { reviewed = undefined; ticket = ++revision; }
          else ++revision; // Invalidate any discovery still in flight.
          for(const key of form.keys()) if(!['deviceOrigin','ownerOrigin','workspace','alias','shareAnswers','action'].includes(key) || form.getAll(key).length!==1) throw Error('Invalid request');
          if(action === 'review' && form.has('ownerOrigin') && !form.get('ownerOrigin')) {
            const owner=await discover(form.get('deviceOrigin'),fetcher,scope.signal);
            if(settled || ticket!==revision) { if(!res.destroyed)response(res,409,'Unavailable'); return; }
            form.set('ownerOrigin',owner);
          }
          const result = fields(form);
          if(mode==='existing' && result.workspace!==trustedWorkspace)throw Error('Invalid workspace');
          if (action === 'review') {
            reviewed = JSON.stringify(result);
            const hidden = Object.entries(result).filter(([k]) => k !== 'shareAnswers').map(([k,v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`).join('') + (result.shareAnswers ? '<input type="hidden" name="shareAnswers" value="yes">' : '');
            return response(res, 200, render('Confirm this connection', `<p>${mode==='existing' ? 'Link the current chat. No new agent is started. It keeps its normal tool permissions. Phone requests cannot approve permissions; only this chat can decide how to respond while waiting.' : `New Fleet-managed ${provider === 'claude' ? 'Claude Code' : 'Codex'} session. Edits are disabled.`}</p><p>Device origin: <strong class="value">${escape(result.deviceOrigin)}</strong><br>Owner origin: <strong class="value">${escape(result.ownerOrigin)}</strong><br>${mode==='existing' && provider==='codex'?'Plugin working directory (local connection metadata)':'Local project'}: <strong class="value">${escape(result.workspace)}</strong><br>Alias: <strong>${escape(result.alias)}</strong><br>Share bounded answers: <strong>${result.shareAnswers ? 'On' : 'Off'}</strong></p><form method="post" action="${route}">${hidden}<button name="action" value="confirm">Confirm connection</button></form><p><a href="${route}">Change details</a></p>`, nonce));
          }
          if (action !== 'confirm' || !reviewed || reviewed !== JSON.stringify(result)) throw Error('Invalid request');
          confirming = true;
          response(res, 200, render('Settings confirmed', '<p>Continue in your browser to review owner approval. A connection is not active until approval succeeds.</p>', nonce));
          res.once('finish', () => finish(null, { ...result, provider }));
        } catch {
          if(settled || res.destroyed) return;
          if(ticket && ticket!==revision) return response(res,409,'Unavailable');
          response(res,400,render('Check your details',setupForm(provider,route,form,'Check the device address and project. If discovery is unavailable, enter the owner sign-in address under Advanced.',mode,trustedWorkspace),nonce));
        }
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

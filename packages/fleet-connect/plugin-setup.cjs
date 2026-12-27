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
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style nonce="${nonce}">:root{color-scheme:dark;font:16px system-ui;background:#101316;color:#edf1ef}body{max-width:31rem;margin:clamp(2rem,10vh,6rem) auto;padding:0 1rem}main{background:#1a2022;border:1px solid #35413d;padding:clamp(1.3rem,5vw,2rem);border-radius:18px;box-shadow:0 18px 50px #0005}.brand{color:#a7e6c8;font-size:.8rem;font-weight:750;letter-spacing:.13em}.mark{display:inline-grid;place-items:center;border-radius:8px;background:#a7e6c8;color:#102018;width:30px;height:30px;margin-right:.6rem}h1{font-size:1.75rem;letter-spacing:-.035em;margin:1.35rem 0 .4rem}p{line-height:1.5;color:#bbc7c1}label{display:block;margin:1rem 0 .35rem;font-weight:600}input:not([type=checkbox]){box-sizing:border-box;width:100%;padding:.75rem;background:#101618;color:inherit;border:1px solid #65766d;border-radius:8px;font:inherit}button{width:100%;margin-top:1.25rem;padding:.8rem 1rem;font:inherit;font-weight:700;background:#a7e6c8;color:#102018;border:0;border-radius:8px;cursor:pointer}button:disabled{opacity:.45;cursor:not-allowed}details{border-top:1px solid #35413d;margin-top:1.3rem;padding-top:1rem}summary{cursor:pointer;color:#cbd8d1}a{color:#a7e6c8} :focus-visible{outline:3px solid #ffd980;outline-offset:3px}.value{overflow-wrap:anywhere} .caption{font-size:.9rem}</style></head><body><main><div class="brand"><span class="mark" aria-hidden="true">F</span>VOICE FLEET</div><h1>${escape(title)}</h1>${body}</main></body></html>`;
}
function configuredDevice(serviceOrigin) {
  if (serviceOrigin !== undefined) return serviceOrigin ? origin(serviceOrigin).origin : undefined;
  const file=path.join(__dirname,'fleet-service.json');
  let value;
  try {
    const stat=fs.lstatSync(file);
    if(!stat.isFile() || stat.isSymbolicLink() || stat.size>4096) throw Error('Invalid service configuration');
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!data || typeof data!=='object' || Array.isArray(data) || Object.keys(data).join(',')!=='deviceOrigin' || typeof data.deviceOrigin!=='string') throw Error('Invalid service configuration');
    value=data.deviceOrigin;
  } catch(error) { if(error.code!=='ENOENT') throw Error('Invalid service configuration'); }
  value ??= process.env.FLEET_DEVICE_ORIGIN;
  return value ? origin(value).origin : undefined;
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
function setupForm(provider, route, form, message = '', mode='managed', trustedWorkspace, configured, defaultAlias) {
  const value = key => escape(form?.get(key) ?? (key==='alias' ? defaultAlias : ''));
  const projectLabel=mode==='existing' && provider==='codex'?'Plugin working directory (local connection metadata)':'Absolute local project directory';
  const projectNote=mode==='existing' && provider==='codex'?'This is local connection metadata only; it grants no file access and does not determine the chat workspace or tool permissions.':'';
  const intro=mode==='existing' ? 'This links the current chat. No new agent is started. Phone follow-ups are received only while this chat is waiting. This chat keeps its normal tool permissions; a phone cannot approve permissions or bypass them. The chat decides how to respond.' : 'This creates a new Fleet-managed session. Existing matching settings may reconnect a previous grant; revoke it to switch accounts. Edits are disabled.';
  const alias=`<label for="alias">Chat name</label><input id="alias" name="alias" pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*" maxlength="32" required autocomplete="off" value="${value('alias')}">`;
  const owner=configured ? '<input type="hidden" name="ownerOrigin" value="">' : `<label for="owner">Fleet owner HTTPS address</label><input id="owner" name="ownerOrigin" type="url" autocomplete="off" value="${value('ownerOrigin')}"><p class="caption">Only needed if sign-in discovery is unavailable.</p>`;
  const advanced=`<details${message ? ' open' : ''}><summary>Connection settings</summary>${alias}${owner}<p class="caption">${intro}</p><label for="workspace">${projectLabel}</label>${projectNote ? `<p class="caption">${projectNote}</p>` : ''}<input id="workspace" name="workspace" autocomplete="off" value="${escape(mode==='existing' ? trustedWorkspace : (form?.get('workspace') ?? ''))}"${mode==='existing' ? ' readonly' : ''}><label><input type="checkbox" name="shareAnswers" value="yes"${form?.get('shareAnswers') === 'yes' ? ' checked' : ''}> Share bounded provider answers with Fleet</label></details>`;
  const server=configured ? `<input type="hidden" name="deviceOrigin" value="${escape(configured)}"><button name="action" value="review">Continue to Fleet</button>${advanced}` : `<p>Fleet sign-in isn't configured for this installation yet.</p><button disabled type="button">Continue to Fleet</button><details${message ? ' open' : ''}><summary>Use your own Fleet server</summary><label for="device">Fleet server</label><input id="device" name="deviceOrigin" type="url" autocomplete="off" value="${value('deviceOrigin')}"><p class="caption">Enter the device HTTPS address from your operator.</p><button name="action" value="review">Continue with your server</button>${advanced}</details>`;
  const sentence=mode==='managed' ? 'Choose a project in Connection settings to continue.' : `Bring ${provider === 'claude' ? 'Claude Code' : 'Codex'} to your Fleet account.`;
  return `${message ? `<p role="alert">${escape(message)}</p>` : ''}<p>${sentence}</p><form method="post" action="${route}">${server}</form>`;
}

async function requestSetup({ provider, openBrowser, signal, fetcher = fetch, mode='managed', workspace, defaultAlias='chat', serviceOrigin, sameTab = false, requireConfigured = false }) {
  if(!['managed','existing'].includes(mode))throw Error('Invalid setup');
  let trustedWorkspace;
  if(mode==='existing'){if(typeof workspace!=='string'||!path.isAbsolute(workspace)||/[\0\r\n]/.test(workspace))throw Error('Invalid workspace');trustedWorkspace=fs.realpathSync(workspace);if(!fs.statSync(trustedWorkspace).isDirectory())throw Error('Invalid workspace');}
  if (!['claude', 'codex'].includes(provider) || typeof openBrowser !== 'function') throw Error('Invalid setup');
  if (typeof defaultAlias!=='string' || defaultAlias.length>32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(defaultAlias)) throw Error('Invalid setup');
  if (signal?.aborted) throw Error('Setup cancelled');
  const configured = configuredDevice(serviceOrigin);
  if (requireConfigured && !configured) throw Error('Fleet service is not configured');
  // A configured chat already has a trusted workspace and destination. Only
  // the owner grant needs a browser. Reusing a matching grant opens nothing.
  // A dev catalog can explicitly request the sharing review. The checkbox is
  // always off until selected, and this never changes the configured origin.
  if (configured && mode === 'existing' && sameTab && process.env.FLEET_REVIEW_SHARING !== '1') {
    const ownerOrigin = await discover(configured, fetcher, signal ?? new AbortController().signal);
    if (signal?.aborted) throw Error('Setup cancelled');
    let opened = false;
    return {
      provider, deviceOrigin: configured, ownerOrigin,
      workspace: trustedWorkspace, alias: defaultAlias, shareAnswers: false,
      openApproval(url) {
        if (signal?.aborted || opened) throw Error('Approval unavailable');
        const target = new URL(url);
        if (target.origin !== ownerOrigin || target.protocol !== 'https:' ||
            target.pathname !== '/device' || target.username || target.password || target.hash ||
            !/^\?code=[A-Za-z0-9_-]{4,128}$/.test(target.search))
          throw Error('Invalid approval destination');
        opened = true;
        return openBrowser(target.href, 'owner');
      },
    };
  }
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
    const response = (res, status, body, referrer = 'strict-origin') => {
      res.writeHead(status, { 'content-type':'text/html; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'x-frame-options':'DENY', 'referrer-policy':referrer, 'content-security-policy':`default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` });
      res.end(body);
    };
    server = http.createServer((req, res) => {
      const expected = `127.0.0.1:${port}`, localOrigin = `http://${expected}`;
      if (settled || confirming || req.headers.host !== expected || req.url !== route || (req.headers.origin && req.headers.origin !== localOrigin)) return response(res, 403, 'Unavailable');
      if (req.method === 'GET') {
        return response(res, 200, render('Sign in to Fleet', setupForm(provider,route,undefined,'',mode,trustedWorkspace,configured,defaultAlias), nonce));
      }
      if (req.method !== 'POST' || req.headers.origin !== localOrigin || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded' || req.headers['transfer-encoding']) return response(res, 403, 'Unavailable');
      let size = 0, chunks = [], failed = false;
      req.on('data', chunk => { size += chunk.length; if (size > MAX_BODY) { failed = true; req.destroy(); } else chunks.push(chunk); });
      req.on('error', () => {});
      req.on('end', async () => {
        if (failed || settled) return;
        if (confirming) return response(res, 409, 'Unavailable');
        let form, action, ticket;
        try {
          form = new URLSearchParams(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)));
          action = form.get('action');
          if (action === 'review') { reviewed = undefined; ticket = ++revision; }
          else ++revision; // Invalidate any discovery still in flight.
          for(const key of form.keys()) if(!['deviceOrigin','ownerOrigin','workspace','alias','shareAnswers','action'].includes(key) || form.getAll(key).length!==1) throw Error('Invalid request');
          if(configured && (origin(form.get('deviceOrigin')).origin!==configured || (action==='review' && form.get('ownerOrigin')!=='')))throw Error('Invalid service configuration');
          if(action === 'review' && form.has('ownerOrigin') && !form.get('ownerOrigin')) {
            const owner=await discover(form.get('deviceOrigin'),fetcher,scope.signal);
            if(settled || ticket!==revision) { if(!res.destroyed)response(res,409,'Unavailable'); return; }
            form.set('ownerOrigin',owner);
          }
          const result = fields(form);
          if(configured && result.deviceOrigin!==configured)throw Error('Invalid device origin');
          if(mode==='existing' && result.workspace!==trustedWorkspace)throw Error('Invalid workspace');
          if (action === 'review') {
            reviewed = JSON.stringify(result);
            const hidden = Object.entries(result).filter(([k]) => k !== 'shareAnswers').map(([k,v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`).join('') + (result.shareAnswers ? '<input type="hidden" name="shareAnswers" value="yes">' : '');
            return response(res, 200, render('Review connection', `<p>${mode==='existing' ? 'Link this chat as' : 'Create a Fleet-managed session named'} <strong>${escape(result.alias)}</strong>.</p><p>${mode==='existing' ? 'This chat keeps its normal tool permissions. Phone requests cannot approve permissions or actions.' : 'Edits are disabled for this session.'}</p><p class="caption">Fleet server: <strong class="value">${escape(result.deviceOrigin)}</strong><br>Sign-in: <strong class="value">${escape(result.ownerOrigin)}</strong></p><details><summary>Connection details</summary><p>${mode==='existing' && provider==='codex'?'Plugin working directory (local connection metadata)':'Local project'}: <strong class="value">${escape(result.workspace)}</strong><br>Share bounded answers: <strong>${result.shareAnswers ? 'On' : 'Off'}</strong></p></details><form method="post" action="${route}">${hidden}<button name="action" value="confirm">Sign in with Fleet</button></form><p><a href="${route}">Change details</a></p>`, nonce));
          }
          if (action !== 'confirm' || !reviewed || reviewed !== JSON.stringify(result)) throw Error('Invalid request');
          confirming = true;
          if (sameTab) {
            // Release the reviewed settings to the runtime but keep this POST open
            // until enrollment supplies its verified URL or reuses an existing grant.
            clearTimeout(timer);
            const available = () => !settled && !res.destroyed && !res.writableEnded;
            const complete = (status, html) => {
              if (!available()) return;
              res.once('finish', () => finish());
              response(res, status, html, 'no-referrer');
            };
            const fail = () => complete(502, render('Could not connect',
              '<p>Return to your chat and try Fleet Connect again.</p>', nonce));
            const approvalPage = {
              open(url) {
                if (!available()) throw Error('Approval page unavailable');
                const target = new URL(url);
                if (target.origin !== result.ownerOrigin || target.protocol !== 'https:' ||
                    target.pathname !== '/device' || target.username || target.password || target.hash ||
                    !/^\?code=[A-Za-z0-9_-]{4,128}$/.test(target.search)) {
                  fail();
                  throw Error('Invalid approval destination');
                }
                const href = escape(target.href);
                const html = render('Continue to Fleet',
                  '<p><a rel="noreferrer" href="' + href + '">Review access in Fleet</a></p>', nonce);
                complete(200, html.replace('</head>', '<meta http-equiv="refresh" content="0;url=' + href + '"></head>'));
              },
              linked: () => complete(200, render('Session linked',
                '<p>Fleet reused your existing approval. Return to your chat.</p>', nonce)),
              fail,
            };
            timer = setTimeout(fail, 30000);
            res.once('close', () => finish());
            resolve({ ...result, provider, approvalPage });
            return;
          }
          response(res, 200, render('Settings confirmed', '<p>Continue in your browser to review owner approval. A connection is not active until approval succeeds.</p>', nonce));
          res.once('finish', () => finish(null, { ...result, provider }));
        } catch {
          if(settled || res.destroyed) return;
          if(ticket && ticket!==revision) return response(res,409,'Unavailable');
          response(res,400,render('Check your details',setupForm(provider,route,form,'Check your Fleet address and project in Advanced settings.',mode,trustedWorkspace,configured,defaultAlias),nonce));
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

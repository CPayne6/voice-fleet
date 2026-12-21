'use strict';

// Mount inside a trusted provider backend. No listener, credentials or execution here.
const states = new Set(['idle', 'running', 'waiting', 'completed', 'failed', 'cancelled']);
const maxBody = 64 * 1024;
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const text = (value, max) => typeof value === 'string' && value.length <= max &&
  !!value.trim() && !/[\u0000\uD800-\uDFFF]/u.test(value);
const id = value => text(value, 256) && !/[\x01-\x1f\x7f]/.test(value);

function header(req, name) {
  const values = req.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}

function reply(res, status, value = {}) {
  if (res.destroyed) return;
  const body = JSON.stringify(value);
  const oversized = Buffer.byteLength(body) > 256 * 1024;
  res.writeHead(oversized ? 503 : status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(status >= 400 ? { Connection: 'close' } : {}),
  });
  res.end(oversized ? '{}' : body);
}

async function input(req, guarded) {
  if (header(req, 'content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      req.headersDistinct['content-encoding'] || Number(req.headers['content-length']) > maxBody) return;
  const parts = [];
  let length = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    length += part.length;
    if (length > maxBody) return;
    parts.push(part);
  }
  try {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
    if (data && Object.keys(data).length === (guarded ? 3 : 2) &&
        (!guarded || (Object.hasOwn(data, 'expectedGeneration') && id(data.expectedGeneration))) &&
        Object.hasOwn(data, 'sessionId') &&
        Object.hasOwn(data, 'message') && id(data.sessionId) && text(data.message, 8192)) return data;
  } catch { /* malformed JSON or UTF-8 */ }
}

// Treat a misconfigured grant as unavailable. Never infer a target from a name.
function scopeOf(grant) {
  const { accountId, grantId, sessions } = grant;
  if (!id(accountId) || !id(grantId) || !Array.isArray(sessions) || sessions.length > 1000) throw Error();
  const scope = new Map();
  for (const { sessionId, generation, name, allowFollowUp = false, requireGeneration = false } of sessions) {
    if (!id(sessionId) || !id(generation) || !id(name) || typeof allowFollowUp !== 'boolean' ||
        typeof requireGeneration !== 'boolean' || scope.has(sessionId)) throw Error();
    scope.set(sessionId, { accountId, grantId, sessionId, generation, name, allowFollowUp, ...(requireGeneration ? { requireGeneration } : {}) });
  }
  return scope;
}

function visible(scope, rows, writable) {
  const result = [];
  const seen = new Set();
  for (const row of rows) {
    const target = scope.get(row.sessionId);
    if (!target || row.accountId !== target.accountId || row.generation !== target.generation ||
        row.ignored !== false || !states.has(row.state)) continue;
    if (seen.has(row.sessionId)) throw Error();
    seen.add(row.sessionId);
    const canFollowUp = writable(target) && target.allowFollowUp && row.state === 'running' && row.canFollowUp === true;
    // Deliberately omit raw titles, tool output, history and provider fields.
    result.push({ id: target.sessionId, name: target.name, state: row.state, canFollowUp,
      ...(target.requireGeneration ? { generation: row.generation } : {}) });
  }
  return result;
}

function createAdapter({ authenticate, provider }) {
  return async function adapter(req, res) {
    try {
      const auth = header(req, 'authorization');
      const token = auth && /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(auth)?.[1];
      if (!token || token.length > 4096) return reply(res, 401);
      const grant = await authenticate(token);
      if (!grant) return reply(res, 401);
      const scope = scopeOf(grant);
      const writable = target => target.requireGeneration
        ? typeof provider.acceptIfGeneration === 'function'
        : typeof provider.acceptIfRunning === 'function';
      if (req.method === 'GET' && req.url === '/v1/sessions') {
        const rows = scope.size ? await provider.read([...scope.values()]) : [];
        return reply(res, 200, { sessions: visible(scope, rows, writable) });
      }
      if (req.method === 'GET' && req.url.startsWith('/v1/sessions/progress?')) {
        const match = /^\/v1\/sessions\/progress\?sessionId=([^&#]+)$/.exec(req.url);
        if (!match) return reply(res, 400);
        let sessionId;
        try { sessionId = decodeURIComponent(match[1].replace(/\+/g, ' ')); }
        catch { return reply(res, 400); }
        const target = scope.get(sessionId);
        if (!target) return reply(res, 404);
        const [row] = visible(new Map([[sessionId, target]]), await provider.read([target]), writable);
        if (!row) return reply(res, 404);
        const { state, canFollowUp, generation } = row;
        return reply(res, 200, { sessionId, state, canFollowUp, generation });
      }
      const guarded = req.url === '/v1/sessions/guarded-follow-ups';
      if (req.method !== 'POST' || (!guarded && req.url !== '/v1/sessions/follow-ups')) return reply(res, 404);
      const idempotencyKey = header(req, 'idempotency-key');
      if (!idempotencyKey || !keyPattern.test(idempotencyKey)) return reply(res, 400);
      const data = await input(req, guarded);
      if (!data) return reply(res, 400);
      const { sessionId, message } = data;
      const target = scope.get(sessionId);
      if (!target) return reply(res, 404);
      if (guarded !== (target.requireGeneration === true) || !target.allowFollowUp || !writable(target)) return reply(res, 403);
      if (guarded && data.expectedGeneration !== target.generation) return reply(res, 409);

      // One atomic provider operation. Never implement as read() followed by send().
      const command = { ...target, message, idempotencyKey, noRevive: true };
      const result = guarded
        ? await provider.acceptIfGeneration({ ...command, expectedGeneration: data.expectedGeneration })
        : await provider.acceptIfRunning(command);
      if (result.kind === 'denied') return reply(res, 403);
      if (result.kind === 'not-found') return reply(res, 404);
      if (result.kind === 'conflict') return reply(res, 409);
      if (!['accepted', 'replayed'].includes(result.kind) || result.sessionId !== sessionId ||
          result.generation !== target.generation || result.idempotencyKey !== idempotencyKey ||
          !id(result.requestId)) return reply(res, 503);
      return reply(res, 202, {
        sessionId, idempotencyKey, requestId: result.requestId,
        ...(guarded ? { generation: result.generation } : {}),
      });
    } catch {
      // No automatic retries. A failed response can follow a committed admission.
      return reply(res, 503);
    }
  };
}

module.exports = { createAdapter };

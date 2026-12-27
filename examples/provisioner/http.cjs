'use strict';

const {checkProvision} = require('../../packages/fleet/dist/session-connector');

function header(req, name) {
  const values = req.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}

// Mount after TLS termination. The operator supplies authentication and atomic creation.
function provisioner({ authenticate, createOnce }) {
  return async (req, res) => {
    function reply(status, body = {}) {
      res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store', Connection:'close' });
      res.end(JSON.stringify(body));
    }
    try {
      if (req.method !== 'POST' || req.url !== '/v1/environments/provision') return reply(404);
      const token = /^Bearer ([A-Za-z0-9._~+/-]{1,4096}=*)$/i.exec(header(req,'authorization') || '')?.[1];
      const grant = token && await authenticate(token);
      if (!grant) return reply(401);
      if (!grant.account || !grant.version || !Array.isArray(grant.projects) || grant.canProvision !== true) return reply(403);
      if (header(req,'content-type') !== 'application/json' || req.headersDistinct['content-encoding']) return reply(415);
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        if ((size += chunk.length) > 4096) return reply(413);
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); }
      catch { return reply(400); }
      if (!body || !Object.hasOwn(body,'project') || !Object.hasOwn(body,'name') || Object.keys(body).length !== 2) return reply(400);
      const { project, name } = body;
      const idempotencyKey = header(req,'idempotency-key');
      try { checkProvision({project,name,idempotencyKey},grant); }
      catch (error) { return reply(error.code === 'denied' ? 403 : 400); }
      const receipt = await createOnce({account:grant.account, version:grant.version, project, name, idempotencyKey});
      if (!receipt) return reply(409);
      const {sessionId,requestId} = receipt;
      if (![sessionId,requestId].every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id))) return reply(503);
      reply(202, {sessionId,requestId,project,name,idempotencyKey});
    } catch { reply(503); }
  };
}

module.exports = {provisioner};

'use strict';
// Codex inserts this field in tools/call metadata. The stdio host is the trust
// boundary: arbitrary local MCP clients can forge metadata and must not be used.
function codexIdentity({ params } = {}) {
  const meta = params && typeof params === 'object' && !Array.isArray(params) && params._meta;
  const id = meta && typeof meta === 'object' && !Array.isArray(meta) && meta.threadId;
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
    ? id
    : null;
}
module.exports = { codexIdentity };

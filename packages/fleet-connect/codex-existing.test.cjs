'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { codexIdentity } = require('./codex-existing.cjs');
test('accepts only host metadata thread UUID and ignores arguments and environment', () => {
  const id = '12345678-1234-4234-8234-123456789abc';
  assert.equal(
    codexIdentity({
      params: { _meta: { threadId: id }, arguments: { threadId: 'bad' } },
      env: { CODEX_THREAD_ID: 'bad' },
    }),
    id,
  );
  assert.equal(
    codexIdentity({ params: { arguments: { threadId: id } }, env: { CODEX_THREAD_ID: id } }),
    null,
  );
  for (const value of [undefined, null, '', id.toUpperCase(), 'not-a-uuid', id + 'x', {}, [], 123])
    assert.equal(codexIdentity({ params: { _meta: { threadId: value } } }), null);
  assert.equal(codexIdentity(), null);
});

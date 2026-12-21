const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const source = readFileSync(require('node:path').join(__dirname, 'voice-ready.cjs'), 'utf8');
async function run(ok) {
  let calls = 0, exit = 0;
  const context = { Buffer, Blob, FormData, AbortSignal, setTimeout: fn => { fn(); }, console: {log(){},error(){}}, process: {set exitCode(value){exit=value;}}, fetch: async () => { calls++; return {ok, json: async () => ({text: ''})}; } };
  vm.runInNewContext(source, context);
  await new Promise(resolve => setTimeout(resolve, 30));
  return {calls, exit};
}
test('voice readiness succeeds only when both endpoints succeed', async () => { assert.deepEqual(await run(true), {calls:2,exit:0}); });
test('voice readiness retries and fails when endpoints fail', async () => { assert.deepEqual(await run(false), {calls:12,exit:1}); });

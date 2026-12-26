'use strict';
const readline = require('node:readline');
const { spawn } = require('node:child_process');
function validateBrowser(url, kind = 'setup') {
  const parsed = new URL(url);
  if (
    parsed.username ||
    parsed.password ||
    (kind === 'setup'
      ? parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
      : parsed.protocol !== 'https:' || parsed.pathname !== '/device')
  )
    throw Error('Invalid browser address');
}
function openBrowser(url, kind = 'setup', launch = spawn) {
  validateBrowser(url, kind);
  const command =
    process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = launch(command, args, { stdio: 'ignore', windowsHide: true });
    } catch (_) {
      reject(Error('Browser unavailable'));
      return;
    }
    child.once('error', () => reject(Error('Browser unavailable')));
    child.once('exit', (code) => (code === 0 ? resolve() : reject(Error('Browser unavailable'))));
  });
}
function createServer({ provider, requestSetup, runtime, browser = openBrowser }) {
  if (!['claude', 'codex'].includes(provider)) throw Error('Invalid provider');
  let pending,
    epoch = 0,
    closed = false,
    failed = false,
    phase = 'idle';
  const cancel = () => {
    epoch++;
    if (pending) pending.abort();
    pending = undefined;
  };
  const tools = [
    {
      name: 'connect',
      description:
        'With explicit user consent, open local setup and connect a NEW Fleet-managed session. Does not attach to this conversation.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'status',
      description: 'Show the local Fleet connection state.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'disconnect',
      description: 'Disconnect locally. The owner must separately revoke the remote grant.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
  ];
  async function call(name, args) {
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length)
      throw Error('No arguments accepted');
    if (closed) throw Error('Closed');
    if (name === 'status')
      return {
        state: pending ? 'pending' : failed ? 'interrupted' : runtime.status().state,
        ...(failed ? { notice: 'Setup or connection failed. Try Connect again.' } : {}),
      };
    if (name === 'disconnect') {
      const setupOnly = phase === 'setup';
      cancel();
      failed = false;
      if (setupOnly) {
        phase = 'idle';
        return { state: 'idle', notice: 'Setup cancelled.' };
      }
      await runtime.disconnect();
      phase = 'idle';
      return { state: 'revoked', notice: 'Revoke the remote grant separately.' };
    }
    if (name !== 'connect') throw Error('Unknown tool');
    if (pending || ['linked', 'online'].includes(runtime.status().state))
      return { state: pending ? 'pending' : runtime.status().state };
    const controller = new AbortController(),
      current = ++epoch;
    pending = controller;
    failed = false;
    phase = 'setup';
    void (async () => {
      try {
        const setup = await requestSetup({ provider, openBrowser: browser, signal: controller.signal });
        if (closed || current !== epoch || controller.signal.aborted) return;
        phase = 'runtime';
        await runtime.connect(setup);
      } catch (_) {
        if (current === epoch && !closed) failed = true;
      } finally {
        if (current === epoch) {
          pending = undefined;
          phase = 'idle';
        }
      }
    })();
    return { state: 'pending', notice: 'Complete local setup. This creates a new Fleet-managed session.' };
  }
  async function close() {
    if (closed) return;
    closed = true;
    cancel();
    await runtime.close();
  }
  return { tools, call, close };
}
async function main() {
  const provider = process.argv[2];
  const { requestSetup } = require('./plugin-setup.cjs');
  const { createRuntime } = require('./plugin-runtime.cjs');
  const server = createServer({
    provider,
    requestSetup,
    runtime: createRuntime({ openBrowser: (url) => openBrowser(url, 'owner') }),
  });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    void (async () => {
      let request;
      try {
        request = JSON.parse(line);
        if (
          !request ||
          typeof request !== 'object' ||
          Array.isArray(request) ||
          request.jsonrpc !== '2.0' ||
          typeof request.method !== 'string'
        ) {
          process.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: request?.id ?? null,
              error: { code: -32600, message: 'Invalid request' },
            }) + '\n',
          );
          return;
        }
        if (request.id === undefined) return;
        let result;
        if (request.method === 'initialize')
          result = {
            protocolVersion: request.params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'fleet-connect', version: '0.1.1' },
          };
        else if (request.method === 'ping') result = {};
        else if (request.method === 'tools/list') result = { tools: server.tools };
        else if (request.method === 'tools/call') {
          try {
            const value = await server.call(request.params?.name, request.params?.arguments ?? {});
            result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
          } catch (_) {
            result = { isError: true, content: [{ type: 'text', text: 'Fleet request failed.' }] };
          }
        } else {
          process.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: request.id,
              error: { code: -32601, message: 'Method not found' },
            }) + '\n',
          );
          return;
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
      } catch (_) {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: request?.id ?? null,
            error: { code: -32700, message: 'Invalid request' },
          }) + '\n',
        );
      }
    })();
  });
  rl.on('close', () => {
    void server.close();
  });
}
if (require.main === module)
  main().catch(() => {
    process.exitCode = 1;
  });
module.exports = { createServer, openBrowser, validateBrowser };

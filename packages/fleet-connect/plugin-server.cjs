'use strict';
const readline = require('node:readline');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveProvider } = require('./session.cjs');

async function providerPreflight(provider, { signal, resolver = resolveProvider, execute = execFile } = {}) {
  const target = resolver(provider);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-provider-check-'));
  const env = {};
  for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT'])
    if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    CODEX_HOME: home,
    CLAUDE_CONFIG_DIR: home,
    CI: '1',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_AUTOUPDATER: '1',
  });
  try {
    const stdout = await new Promise((resolve, reject) =>
      execute(
        target.bin,
        [...target.prefix, '--version'],
        { env, cwd: home, timeout: 5000, maxBuffer: 1024, windowsHide: true, signal },
        (error, output) => (error ? reject(error) : resolve(output)),
      ),
    );
    const match = String(stdout).match(/(?:^|\s)(\d{1,4}\.\d{1,4}\.\d{1,4})(?:\s|$)/);
    if (!match) throw Error('Invalid version');
    return { version: match[1] };
  } finally {
    await fs.rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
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
function createServer({
  provider,
  requestSetup,
  runtime,
  browser = openBrowser,
  preflight = providerPreflight,
}) {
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
    try {
      await preflight(provider, { signal: controller.signal });
    } catch (_) {
      if (current !== epoch || closed || controller.signal.aborted)
        return { state: 'idle', notice: 'Setup cancelled.' };
      pending = undefined;
      phase = 'idle';
      failed = true;
      return {
        state: 'interrupted',
        notice: `${provider === 'claude' ? 'Claude Code' : 'Codex'} CLI unavailable. Install it locally and try Connect again.`,
      };
    }
    if (current !== epoch || closed || controller.signal.aborted)
      return { state: 'idle', notice: 'Setup cancelled.' };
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
            serverInfo: { name: 'fleet-connect', version: '0.1.2' },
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
module.exports = { createServer, openBrowser, validateBrowser, providerPreflight };

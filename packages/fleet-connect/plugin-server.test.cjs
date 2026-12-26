'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createServer: makeServer, providerPreflight } = require('./plugin-server.cjs');
const createServer = (options) => makeServer({ preflight: async () => ({ version: '1.2.3' }), ...options });
const tick = () => new Promise((r) => setImmediate(r));
test('connect requires explicit action, passes provider, and reports linked without exposing setup', async () => {
  let setupCalls = 0,
    state = 'idle',
    passed;
  const setup = { provider: 'codex', workspace: 'private' };
  const runtime = {
    status: () => ({ state }),
    connect: async (x) => {
      passed = x;
      state = 'linked';
    },
    disconnect: async () => {
      state = 'revoked';
    },
    close: async () => {},
  };
  const server = createServer({
    provider: 'codex',
    runtime,
    requestSetup: async (x) => {
      setupCalls++;
      assert.equal(x.provider, 'codex');
      return setup;
    },
    browser: () => {},
  });
  assert.deepEqual(await server.call('status', {}), { state: 'idle' });
  assert.equal(setupCalls, 0);
  assert.equal((await server.call('connect', {})).state, 'pending');
  await tick();
  assert.equal(passed, setup);
  assert.deepEqual(await server.call('status', {}), { state: 'linked' });
  await assert.rejects(server.call('connect', { workspace: 'unsafe' }));
  assert.equal((await server.call('disconnect', {})).state, 'revoked');
  await server.close();
});
test('disconnect cancels pending setup; late completion cannot connect', async () => {
  let resolve,
    connected = 0;
  const runtime = {
    status: () => ({ state: 'idle' }),
    connect: async () => connected++,
    disconnect: async () => {},
    close: async () => {},
  };
  const server = createServer({
    provider: 'claude',
    runtime,
    requestSetup: ({ signal }) =>
      new Promise((r) => {
        resolve = r;
        signal.addEventListener('abort', () => {});
      }),
  });
  await server.call('connect', {});
  await server.call('disconnect', {});
  resolve({});
  await tick();
  assert.equal(connected, 0);
  await server.close();
});
test('setup errors are sanitized and retryable', async () => {
  let count = 0;
  const runtime = {
    status: () => ({ state: 'idle' }),
    connect: async () => {},
    disconnect: async () => {},
    close: async () => {},
  };
  const s = createServer({
    provider: 'claude',
    runtime,
    requestSetup: async () => {
      count++;
      throw Error('secret');
    },
  });
  await s.call('connect', {});
  await tick();
  assert.match(JSON.stringify(await s.call('status', {})), /interrupted/);
  assert.doesNotMatch(JSON.stringify(await s.call('status', {})), /secret/);
  await s.call('connect', {});
  await tick();
  assert.equal(count, 2);
  await s.close();
});
test('bundled SDK matches repository source when available', () => {
  const source = path.join(__dirname, '../agent-sdk/index.cjs');
  if (fs.existsSync(source))
    assert.deepEqual(fs.readFileSync(path.join(__dirname, 'vendor/agent-sdk.cjs')), fs.readFileSync(source));
});
test('separate manifest providers', () => {
  const c = require('./.mcp.json').mcpServers['fleet-connect'];
  const x = require('./mcp.json').mcpServers['fleet-connect'];
  assert.equal(c.args[1], 'claude');
  assert.equal(x.args[1], 'codex');
  assert.match(x.args[0], /\$\{PLUGIN_ROOT\}/);
});
test('local setup and owner handoff accept only their respective safe URLs', () => {
  const { validateBrowser } = require('./plugin-server.cjs');
  assert.doesNotThrow(() => validateBrowser('http://127.0.0.1:1234/setup'));
  assert.doesNotThrow(() => validateBrowser('https://fleet.example/device?code=locator', 'owner'));
  assert.throws(() => validateBrowser('https://fleet.example/device'));
  assert.throws(() => validateBrowser('http://fleet.example/device', 'owner'));
  assert.throws(() => validateBrowser('https://user:pass@fleet.example/device', 'owner'));
  assert.throws(() => validateBrowser('https://fleet.example/elsewhere', 'owner'));
});
test('disconnect during setup never calls runtime disconnect for another instance', async () => {
  let resolve,
    disconnects = 0;
  const runtime = {
    status: () => ({ state: 'idle' }),
    connect: async () => {},
    disconnect: async () => {
      disconnects++;
      throw Error('idle');
    },
    close: async () => {},
  };
  const s = createServer({
    provider: 'codex',
    runtime,
    requestSetup: () => new Promise((r) => (resolve = r)),
  });
  await s.call('connect', {});
  assert.deepEqual(await s.call('disconnect', {}), { state: 'idle', notice: 'Setup cancelled.' });
  resolve({});
  await tick();
  assert.equal(disconnects, 0);
  await s.close();
});
test('browser launcher errors are rejected without leaking address', async () => {
  const { openBrowser } = require('./plugin-server.cjs'),
    { EventEmitter } = require('node:events');
  const launch = () => {
    const child = new EventEmitter();
    process.nextTick(() => child.emit('error', Error('secret')));
    return child;
  };
  await assert.rejects(
    openBrowser('http://127.0.0.1:1234/setup', 'setup', launch),
    /^Error: Browser unavailable$/,
  );
});
test('status is read-only and does not open a browser', async () => {
  let opened = 0;
  const runtime = {
    status: () => ({ state: 'idle' }),
    connect: async () => {},
    disconnect: async () => {},
    close: async () => {},
  };
  const s = createServer({
    provider: 'codex',
    runtime,
    browser: () => opened++,
    requestSetup: async () => {
      throw Error('must not start');
    },
  });
  assert.deepEqual(await s.call('status', {}), { state: 'idle' });
  assert.equal(opened, 0);
  await s.close();
});
test('portable Codex manifest is schema-declared and cache version matches Claude', () => {
  const plugin = require('./plugin.json'),
    mcp = require('./mcp.json'),
    claude = require('./.claude-plugin/plugin.json');
  assert.equal(plugin.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(mcp.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assert.equal(mcp.mcpServers['fleet-connect'].type, 'stdio');
  assert.equal(plugin.version, claude.version);
  assert.equal(plugin.version, '0.1.2');
  assert.equal(
    require('node:fs').existsSync(require('node:path').join(__dirname, '.codex-plugin/plugin.json')),
    false,
  );
});
test('missing provider returns safe actionable result before setup', async () => {
  let opened = false;
  const runtime = {
    status: () => ({ state: 'idle' }),
    connect: async () => {},
    disconnect: async () => {},
    close: async () => {},
  };
  const server = makeServer({
    provider: 'codex',
    runtime,
    requestSetup: async () => {
      opened = true;
    },
    preflight: async () => {
      throw Error('private path');
    },
  });
  const result = await server.call('connect', {});
  assert.equal(result.state, 'interrupted');
  assert.match(result.notice, /Codex CLI unavailable/);
  assert.doesNotMatch(JSON.stringify(result), /private path/);
  assert.equal(opened, false);
  await server.close();
});
test('preflight uses resolved executable and isolated environment with bounded output', async () => {
  let captured;
  const result = await providerPreflight('claude', {
    resolver: () => ({ bin: 'fixture', prefix: ['cli.js'] }),
    execute: (bin, args, options, callback) => {
      captured = { bin, args, options };
      callback(null, '2.4.6 (Claude Code)\n');
    },
  });
  assert.equal(result.version, '2.4.6');
  assert.equal(captured.bin, 'fixture');
  assert.deepEqual(captured.args, ['cli.js', '--version']);
  assert.equal(captured.options.timeout, 5000);
  assert.equal(captured.options.maxBuffer, 1024);
  assert.equal(captured.options.windowsHide, true);
  assert.equal(captured.options.env.HOME, captured.options.env.CLAUDE_CONFIG_DIR);
  assert.notEqual(captured.options.env.HOME, process.env.HOME);
  assert.equal(captured.options.env.HTTPS_PROXY, 'http://127.0.0.1:1');
  assert.equal(fs.existsSync(captured.options.cwd), false);
});
test('preflight cancellation does not run setup or revoke another runtime', async () => {
  let resolve,
    setup = 0,
    disconnect = 0;
  const runtime = {
    status: () => ({ state: 'idle' }),
    connect: async () => {},
    disconnect: async () => {
      disconnect++;
    },
    close: async () => {},
  };
  const server = makeServer({
    provider: 'claude',
    runtime,
    requestSetup: async () => setup++,
    preflight: () => new Promise((r) => (resolve = r)),
  });
  const connecting = server.call('connect', {});
  assert.equal((await server.call('disconnect', {})).state, 'idle');
  resolve({ version: '1.2.3' });
  assert.equal((await connecting).state, 'idle');
  assert.equal(setup, 0);
  assert.equal(disconnect, 0);
  await server.close();
});
test('MCP server version matches both plugin manifests', async () => {
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, [path.join(__dirname, 'plugin-server.cjs'), 'codex'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const result = new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) {
        try {
          resolve(JSON.parse(output.split('\n')[0]));
        } catch (e) {
          reject(e);
        }
      }
    });
    child.on('error', reject);
  });
  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    }) + '\n',
  );
  try {
    assert.equal((await result).result.serverInfo.version, require('./plugin.json').version);
  } finally {
    child.stdin.end();
    child.kill();
  }
});

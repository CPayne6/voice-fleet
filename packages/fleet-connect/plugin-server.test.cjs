'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createServer: makeServer, providerPreflight } = require('./plugin-server.cjs');
const createServer = (options) => makeServer({ preflight: async () => ({ version: '1.2.3' }), ...options });
const tick = () => new Promise((r) => setImmediate(r));
for(const provider of ['claude','codex']) test(provider+' continuous waits require opt-in and stay scoped to the linked chat',async()=>{
  let now=1,state='idle',turns=0;
  const runtime={
    status:()=>({state}),linkExisting:async()=>{state='linked';},close:async()=>{},
    waitExisting:async({timeoutMs})=>{assert.ok(timeoutMs<=45000);return {receipt:String(++turns),instruction:'check'};},
    replyExisting:async({receipt})=>{assert.equal(receipt,String(turns));return {state:'completed'};},
  };
  const s=createServer({provider,runtime,now:()=>now,identify:({params})=>({localIdentity:params.id,workspace:process.cwd()}),
    requestSetup:async()=>({provider,workspace:process.cwd()})});
  const call=(args,id='a')=>s.call('wait_for_phone',args,{id});
  const next={continueListening:true};
  await s.call('link_this_chat',{},{id:'a'});await tick();
  assert.equal((await call(next)).listening,false);
  await assert.rejects(call({listenMinutes:61}));
  await assert.rejects(call({listenMinutes:5,stop:true}));
  for(let n=1;n<=3;n++){
    const turn=await call(n===1?{listenMinutes:2}:next);
    assert.equal(turn.listening,true);
    assert.equal(turn.receipt,String(n));
    await assert.rejects(call(next,'different-chat'));
    assert.equal((await s.call('reply_to_phone',{receipt:turn.receipt,answer:'done'},{id:'a'})).listening,true);
    now+=30000;
  }
  now+=30000;
  assert.equal((await call(next)).listening,false);
  assert.equal(turns,3);
  runtime.waitExisting=({signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve(null),{once:true}));
  const pending=call({listenMinutes:1});await tick();
  assert.equal((await call({stop:true})).listening,false);
  assert.equal((await pending).listening,false);
  assert.equal((await call(next)).listening,false);
  await s.close();
});
test('cooperative calls stay bound to the verified chat and cancellation stops a waiter', async () => {
  let state='idle', calls=0, disconnected=0;
  const runtime={status:()=>({state}),linkExisting:async input=>{assert.equal(input.localIdentity,'codex:thread-a');state='linked';},
    waitExisting:({signal})=>new Promise(resolve=>{calls++;if(signal.aborted)resolve(null);else signal.addEventListener('abort',()=>resolve(null),{once:true});}),
    replyExisting:async()=>({state:'completed'}),disconnect:async()=>{disconnected++;state='revoked';},close:async()=>{}};
  const s=createServer({provider:'codex',runtime,identify:({params})=>params._meta?.trusted ?? null,
    requestSetup:async input=>{assert.equal(input.mode,'existing');return {provider:'codex',workspace:input.workspace};}});
  const params=id=>({name:'link_this_chat',arguments:{},_meta:{trusted:id}});
  assert.equal((await s.call('link_this_chat',{},params('thread-a'))).state,'pending');await tick();
  await assert.rejects(s.call('link_this_chat',{},params('thread-b')));
  await assert.rejects(s.call('connect',{}));
  await assert.rejects(s.call('wait_for_phone',{},params(null)));
  const signal=new AbortController();const wait=s.call('wait_for_phone',{},params('thread-a'),signal.signal);await tick();signal.abort();
  assert.equal((await wait).state,'waiting');assert.equal(calls,1);
  await assert.rejects(s.call('reply_to_phone',{receipt:'r',answer:'x'.repeat(501)},params('thread-a')));
  await assert.rejects(s.call('disconnect',{},params('thread-b')));
  assert.equal((await s.call('disconnect',{},params('thread-a'))).state,'revoked');assert.equal(disconnected,1);
  await s.close();
});
test('interrupted status gives fixed recovery guidance without private runtime text', async () => {
  const runtime={status:()=>({state:'interrupted',notice:'private detail'}),close:async()=>{},disconnect:async()=>{}};
  const s=createServer({provider:'claude',runtime,requestSetup:async()=>{}});
  const result=await s.call('status',{});
  assert.match(result.notice,/Revoke this grant/);assert.doesNotMatch(JSON.stringify(result),/private detail/);
  await s.close();
});
test('MCP cancellation notification aborts only the matching in-flight request', async () => {
  const { PassThrough }=require('node:stream'), { serve }=require('./plugin-server.cjs');
  const input=new PassThrough(), output=new PassThrough();let seen,closed=false, text='';
  output.setEncoding('utf8');output.on('data',chunk=>{text+=chunk;});
  serve({call:(_name,_args,_params,signal)=>new Promise(resolve=>{seen=signal;signal.addEventListener('abort',()=>resolve({state:'waiting'}),{once:true});}),close:async()=>{closed=true;}},input,output);
  input.write(JSON.stringify({jsonrpc:'2.0',id:17,method:'tools/call',params:{name:'wait_for_phone',arguments:{}}})+'\n');
  await tick();assert.ok(seen);assert.equal(seen.aborted,false);
  input.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:18}})+'\n');await tick();assert.equal(seen.aborted,false);
  input.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:17}})+'\n');await tick();
  assert.equal(seen.aborted,true);assert.match(text,/"id":17/);input.end();await tick();assert.equal(closed,true);
});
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
  assert.equal(plugin.version, '0.1.8');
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

test('enrollment uses the current setup response; errors and resumes complete that response', async () => {
  for (const result of ['new', 'resume', 'failed']) {
    const events = [];
    let handedOff = false;
    const server = createServer({
      provider: 'codex',
      browser: () => events.push('unexpected window'),
      requestSetup: async ({ sameTab }) => {
        assert.equal(sameTab, true);
        return {
          provider: 'codex',
          approvalPage: {
            open: () => { events.push('approval'); handedOff = true; },
            linked: () => { if (!handedOff) events.push('linked'); },
            fail: () => events.push('failed'),
          },
        };
      },
      runtime: {
        status: () => ({ state: 'idle' }),
        connect: async (input) => {
          if (result === 'failed') throw Error('Private setup failure');
          if (result === 'new') input.openApproval('https://owner.example/device?code=abcd');
        },
        close: async () => {},
      },
    });
    assert.equal((await server.call('connect', {})).state, 'pending');
    await tick();
    assert.deepEqual(events, [result === 'new' ? 'approval' : result === 'resume' ? 'linked' : 'failed']);
    await server.close();
  }
});

test('Codex explains missing host identity without accepting argument IDs or exposing values', async t => {
  const { PassThrough } = require('node:stream');
  const { serve } = require('./plugin-server.cjs');
  const input = new PassThrough(), output = new PassThrough();
  let setup = 0;
  const server = createServer({
    provider: 'codex',
    requestSetup: async () => { setup++; },
    runtime: { status: () => ({state:'idle'}), close: async () => {} },
  });
  serve(server, input, output);
  let id = 0;
  const uuid = 'abcd1234-abcd-1234-abcd-123456789012';
  async function check(meta, expected) {
    const response = new Promise(resolve => output.once('data', chunk => resolve(JSON.parse(chunk))));
    input.write(JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{
      name:'link_this_chat',arguments:meta?.threadId === uuid ? {} : {threadId:uuid},_meta:meta,
    }})+'\n');
    const {result} = await response;
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,expected);
    assert.doesNotMatch(JSON.stringify(result),/abcd1234|SENSITIVE/);
  }
  try {
    await check(undefined,/did not send tool metadata/);
    await check({sessionId:'SENSITIVE'},/did not include a thread ID/);
    await check({threadId:'SENSITIVE'},/unsupported thread ID/);
    t.mock.method(require('node:fs/promises'), 'realpath', async () => { throw Error('SENSITIVE'); });
    await check({threadId:uuid},/plugin working directory/);
    assert.equal(setup,0);
    assert.deepEqual(await server.call('status',{}),{state:'idle'});
  } finally { input.end(); }
});

test('missing or unreachable configured service interrupts linking without server fields or enrollment', async () => {
  const { requestSetup } = require('./plugin-setup.cjs');
  for (const serviceOrigin of [null, 'https://device.invalid']) {
    let launches = 0, starts = 0;
    const server = createServer({
      provider:'claude', identify:()=>({localIdentity:'chat-a',workspace:__dirname}),
      browser:()=>{launches++;},
      requestSetup:options=>requestSetup({...options, serviceOrigin, fetcher:async()=>{throw Error('private network details');}}),
      runtime:{status:()=>({state:'idle'}),linkExisting:()=>{starts++;},close:async()=>{}},
    });
    const outcome = await server.call('link_this_chat',{});
    assert.equal(outcome.state,'interrupted');
    assert.match(outcome.notice,/operator/);
    assert.doesNotMatch(outcome.notice,/private network details/);
    assert.equal(launches,0);
    assert.equal(starts,0);
    await server.close();
  }
});

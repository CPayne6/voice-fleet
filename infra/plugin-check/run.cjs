'use strict';
// Disposable hosted + native-plugin integration with a real installed Codex CLI and scripted loopback provider.
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  http = require('node:http'),
  https = require('node:https'),
  assert = require('node:assert/strict');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../..');
if (!process.env.FLEET_PLUGIN_FIXTURE_CHILD) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-plugin-proof-'));
  try {
    const openssl =
      process.env.FLEET_FIXTURE_OPENSSL ||
      (process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl');
    execFileSync(
      openssl,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        path.join(dir, 'key.pem'),
        '-out',
        path.join(dir, 'cert.pem'),
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
      ],
      { stdio: 'ignore' },
    );
    for (const provider of ['codex', 'claude']) {
      const item = path.join(dir, provider);
      fs.mkdirSync(item);
      fs.copyFileSync(path.join(dir, 'key.pem'), path.join(item, 'key.pem'));
      fs.copyFileSync(path.join(dir, 'cert.pem'), path.join(item, 'cert.pem'));
      const child = spawnSync(process.execPath, [__filename], {
        env: {
          ...process.env,
          FLEET_PLUGIN_FIXTURE_CHILD: '1',
          FLEET_PLUGIN_FIXTURE_PROVIDER: provider,
          FLEET_PLUGIN_FIXTURE_DIR: item,
          NODE_EXTRA_CA_CERTS: path.join(item, 'cert.pem'),
        },
        stdio: 'inherit',
        timeout: 180000,
      });
      if (child.status !== 0) throw Error('Plugin integration failed');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
  return;
}
const provider = process.env.FLEET_PLUGIN_FIXTURE_PROVIDER,
  work = process.env.FLEET_PLUGIN_FIXTURE_DIR,
  req = createRequire(path.join(root, 'apps/control/dist/main.js'));
const { PGlite } = req('@electric-sql/pglite'),
  { migrate } = req('./database'),
  { HostedDevices } = req('./hosted-devices'),
  { HostedBrokers } = req('./hosted-broker'),
  { HostedEvents } = req('./hosted-events'),
  { HostedVoices } = req('./hosted-voice'),
  { handleTranscript } = req('@fleet/voice/dist/commands'),
  { createHostedHttp } = req('./hosted-http'),
  { createHostedOwnerVerifier } = req('./hosted-auth');
const installed = path.join(work, 'installed-plugin'),
  source = path.join(root, 'packages/fleet-connect');
fs.mkdirSync(path.join(installed, 'vendor'), { recursive: true });
for (const name of [
  'plugin-runtime.cjs',
  'existing-relay.cjs',
  'claude-existing.cjs',
  'codex-existing.cjs',
  'plugin-server.cjs',
  'plugin-setup.cjs',
  'cli.cjs',
  'enroll.cjs',
  'state.cjs',
  'session.cjs',
  'workspace-edits.cjs',
])
  fs.copyFileSync(path.join(source, name), path.join(installed, name));
fs.copyFileSync(
  path.join(root, 'packages/agent-sdk/index.cjs'),
  path.join(installed, 'vendor/agent-sdk.cjs'),
);
const { createRuntime } = require(path.join(installed, 'plugin-runtime.cjs')),
  { createServer } = require(path.join(installed, 'plugin-server.cjs')),
  { requestSetup } = require(path.join(installed, 'plugin-setup.cjs')),
  { runOnce } = require(path.join(installed, 'cli.cjs')),
  { execute } = require(path.join(installed, 'session.cjs')),
  { load } = require(path.join(installed, 'state.cjs'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await wait(100);
  }
  throw Error('Fixture timeout');
}
async function listen(server) {
  await new Promise((r, j) => server.once('error', j).listen(0, '127.0.0.1', r));
  return server.address().port;
}
function stream(res, text) {
  if (provider === 'claude') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const e = (type, body = {}) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...body }) + '\n\n');
    e('message_start', {
      message: {
        id: 'msg_local',
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-4-6',
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    });
    e('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    e('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
    e('content_block_stop', { index: 0 });
    e('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 8 },
    });
    e('message_stop');
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  let n = 0;
  function e(type, body = {}) {
    res.write(
      'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...body, sequence_number: n++ }) + '\n\n',
    );
  }
  const response = {
      id: 'resp_fixture',
      object: 'response',
      created_at: 1700000000,
      status: 'in_progress',
      output: [],
    },
    item = { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'in_progress', content: [] };
  e('response.created', { response });
  e('response.output_item.added', { output_index: 0, item });
  e('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text });
  item.status = 'completed';
  item.content = [{ type: 'output_text', text, annotations: [] }];
  e('response.output_item.done', { output_index: 0, item });
  e('response.completed', {
    response: {
      ...response,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 10, output_tokens: 8, total_tokens: 18 },
    },
  });
  res.end();
}
(async () => {
  const jose = await import(pathToFileURL(req.resolve('jose')).href),
    keys = await jose.generateKeyPair('RS256'),
    issuer = 'https://fixture.invalid',
    audience = 'fixture';
  const token = await new jose.SignJWT({ type: 'app', email: 'fixture@example.invalid' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject('alice')
    .setExpirationTime('10m')
    .sign(keys.privateKey);
  const db = new PGlite();
  let ownerServer, deviceServer, providerServer, plugin;
  const existingRuntimes = [];
  let voices;
  const repo = path.join(work, 'repo'),
    home = path.join(work, 'home'),
    stateDir = path.join(work, 'state');
  fs.mkdirSync(repo);
  fs.mkdirSync(home);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  let calls = 0,
    resumed = false;
  try {
    providerServer = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > 2000000) {
        res.writeHead(413).end();
        return;
      }
      if (req.url.includes('count_tokens')) {
        res.end('{"input_tokens":10}');
        return;
      }
      calls++;
      const second = body.includes('second-turn-849');
      if (second && body.includes('first-turn-283')) resumed = true;
      stream(res, second ? 'second reply' : 'first reply');
    });
    const providerPort = await listen(providerServer);
    const tls = {
      key: fs.readFileSync(path.join(work, 'key.pem')),
      cert: fs.readFileSync(path.join(work, 'cert.pem')),
    };
    ownerServer = https.createServer(tls);
    deviceServer = https.createServer(tls);
    const ownerOrigin = 'https://127.0.0.1:' + (await listen(ownerServer)),
      deviceOrigin = 'https://127.0.0.1:' + (await listen(deviceServer));
    await migrate((sql) => db.exec(sql));
    const store = new HostedDevices(db, ownerOrigin),
      brokers = new HostedBrokers(store),
      events = new HostedEvents(db),
      verify = createHostedOwnerVerifier({ issuer, audience }, keys.publicKey),
      apps = createHostedHttp(store, verify, ownerOrigin, brokers, events, undefined, undefined, {
        deviceOrigin,
      });
    voices = new HostedVoices(brokers, events);
    ownerServer.on('request', apps.owner);
    let discoveries = 0;
    deviceServer.on('request', (req, res) => {
      if (req.url === '/.well-known/voice-fleet') discoveries++;
      apps.device(req, res);
    });
    const owner = { issuer, subject: 'alice' },
      ownerRequest = (route, body) =>
        fetch(ownerOrigin + route, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            'content-type': 'application/json',
            origin: ownerOrigin,
            'cf-access-jwt-assertion': token,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const launch = (bin, args, options) => {
      const env = {
        ...options.env,
        HOME: home,
        USERPROFILE: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        CODEX_HOME: home,
        CI: '1',
        NO_PROXY: 'localhost,127.0.0.1',
        HTTP_PROXY: 'http://127.0.0.1:1',
        HTTPS_PROXY: 'http://127.0.0.1:1',
        CODEX_API_KEY: 'fixture-key',
      };
      if (provider === 'claude')
        Object.assign(env, {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + providerPort,
          ANTHROPIC_AUTH_TOKEN: 'fixture-key',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_AUTOUPDATER: '1',
          CLAUDE_CONFIG_DIR: home,
        });
      else
        args = [
          ...args.slice(0, 1),
          ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="unelevated"'] : []),
          '-c',
          'model_provider="fleet"',
          '-c',
          'model_providers.fleet.name="Fleet"',
          '-c',
          'model_providers.fleet.wire_api="responses"',
          '-c',
          'model_providers.fleet.env_key="CODEX_API_KEY"',
          '-c',
          'model_providers.fleet.supports_websockets=false',
          '-c',
          'model_providers.fleet.base_url=' + JSON.stringify('http://127.0.0.1:' + providerPort + '/v1'),
          ...args.slice(1),
        ];
      return spawn(bin, args, { ...options, env });
    };
    const runtime = () =>
      createRuntime({
        stateDirectory: stateDir,
        pollIntervalMs: 100,
        openBrowser: () => assert.fail('Runtime attempted a second browser launch'),
        runOnce: (file, id, _a, _b, guard) =>
          runOnce(
            file,
            id,
            undefined,
            (state, item, persist, _launch, actualGuard, resolver, edit) =>
              execute(state, item, persist, launch, actualGuard, resolver, edit),
            guard,
          ),
      });
    let setupCount = 0, setupInvocations = 0, approvals = 0;
    const fixtureSetup = options => requestSetup({...options,serviceOrigin:setupInvocations++===0?deviceOrigin:null});
    const browser = async (url, alias = 'atlas') => {
      const discover = setupCount++ === 0;
      const target = new URL(url),
        origin = target.origin;
      assert.equal((await fetch(url)).status, 200);
      const form = new URLSearchParams({
        deviceOrigin,
        ownerOrigin: discover ? '' : ownerOrigin,
        workspace: repo,
        alias,
        shareAnswers: 'yes',
        action: 'review',
      });
      const send = () =>
        fetch(url, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
          body: form,
        });
      const review = await send();
      assert.equal(review.status, 200);
      const html = await review.text();
      assert(
        html.includes('name="ownerOrigin" value="' + ownerOrigin + '"'),
        'review must confirm the expected owner origin',
      );
      if (alias === 'atlas') assert.equal(discoveries, 1, 'restart uses manual origin');
      form.set('ownerOrigin', ownerOrigin);
      form.set('action', 'confirm');
      const confirmation = await send();
      assert.equal(confirmation.status, 200);
      const content = await confirmation.text();
      const redirect = content.match(/<meta http-equiv="refresh" content="0;url=([^"]+)"/i);
      if (!redirect) {
        assert.match(content, /Session linked/i, 'reconnect should reuse its previous grant');
        return;
      }
      assert.equal(confirmation.headers.get('referrer-policy'), 'no-referrer');
      await approve(new URL(redirect[1]), alias);
    };
    const approve = async (approval, alias) => {
      assert.equal(approval.origin, ownerOrigin);
      assert.equal(approval.pathname, '/device');
      assert.deepEqual([...approval.searchParams.keys()], ['code']);
      const response = await ownerRequest('/api/devices/preview', { code: approval.searchParams.get('code') });
      assert.equal(response.status, 200);
      const preview = await response.json();
      assert.equal(preview.bindings[0].displayName, alias);
      assert.equal(
        (await ownerRequest('/api/devices/' + preview.id + '/approve', { grant: 'followup' })).status,
        204,
      );
      approvals++;
    };
    const start = () =>
      createServer({
        provider,
        requestSetup: fixtureSetup,
        runtime: runtime(),
        browser,
        preflight: async () => ({ version: '1.2.3' }),
      });
    plugin = start();
    assert.equal((await plugin.call('connect', {})).state, 'pending');
    await until(async () => ['linked', 'online'].includes((await plugin.call('status', {})).state), 30000);
    const decoyProof = require('node:crypto').randomBytes(32).toString('base64url'),
      decoy = await store.start({
        proof: decoyProof,
        bindings: [
          { provider, displayName: 'decoy', sessionId: 'decoy-session', generation: 'decoy-generation' },
        ],
      });
    await store.preview(owner, decoy.code);
    await store.approve(owner, decoy.id, 'followup');
    const decoyBinding = (await store.claim(decoy.id, decoyProof)).bindings[0];
    const rows = await store.list(owner),
      binding = rows.find((x) => x.displayName === 'atlas');
    assert(binding);
    const route = `/api/devices/${binding.deviceId}/bindings/${binding.id}`,
      target = { sessionId: binding.sessionId, generation: binding.generation };
    const ask = async (message, id) => {
      const response = await ownerRequest(route + '/instructions', {
        ...target,
        instruction: message,
        requestId: id,
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).status, 'accepted');
    };
    const summary = async (text) =>
      until(async () => {
        const r = await ownerRequest(route + '/status?' + new URLSearchParams(target));
        return r.ok && (await r.json()).summary === text;
      }, 45000);
    await ask('first-turn-283', 'first');
    await summary('first reply');
    const files = fs.readdirSync(stateDir).filter((x) => x.endsWith('.json'));
    assert.equal(files.length, 1);
    const file = path.join(stateDir, files[0]),
      firstId = load(file).bindings[0].providerId;
    assert(firstId);
    await plugin.close();
    plugin = start();
    assert.equal((await plugin.call('connect', {})).state, 'pending');
    await until(async () => ['linked', 'online'].includes((await plugin.call('status', {})).state), 30000);
    const replay = await ownerRequest(route + '/instructions', {
      ...target,
      instruction: 'first-turn-283',
      requestId: 'first',
    });
    assert.notEqual(replay.status, 200, 'replayed instruction must be rejected');
    await wait(300);
    assert.equal(calls, 1, 'replay must not invoke provider');
    await ask('second-turn-849', 'second');
    await summary('second reply');
    assert.equal(load(file).bindings[0].providerId, firstId);
    assert(resumed);
    assert.equal(calls, 2);
    assert.equal(
      await brokers.poll(
        decoy.id,
        decoyBinding.id,
        decoyProof,
        decoyBinding.sessionId,
        decoyBinding.generation,
      ),
      null,
      'decoy received no operations',
    );
    assert.equal((await ownerRequest('/api/devices/' + binding.deviceId + '/revoke', {})).status, 204);
    const denied = await ownerRequest(route + '/instructions', {
      ...target,
      instruction: 'third',
      requestId: 'third',
    });
    assert.notEqual(denied.status, 200);
    await wait(500);
    assert.equal(calls, 2);
    const optionsForExisting = () =>
      createRuntime({
        stateDirectory: stateDir,
        pollIntervalMs: 100,
        openBrowser: () => assert.fail('Runtime attempted a second browser launch'),
      });
    const aRuntime = optionsForExisting(),
      bRuntime = optionsForExisting();
    const identify = async ({ params }) => ({ localIdentity: params?._meta?.threadId, workspace: repo });
    const existingServer = (runtime, alias) =>
      createServer({
        provider,
        // Test only the explicit advanced self-host form here. Native chat B uses the default direct policy.
        requestSetup: options => requestSetup({ ...options, requireConfigured: false, serviceOrigin: null }),
        runtime,
        identify,
        browser: (url) => browser(url, alias),
      });
    // Keep manual setup for A to exercise opt-in answers. Configured B must open approval directly.
    let direct = 0;
    const a = existingServer(aRuntime, 'chat-a'),
      b = createServer({
        provider,
        runtime: bRuntime,
        identify,
        requestSetup: options => requestSetup({ ...options, serviceOrigin: deviceOrigin, defaultAlias: 'chat-b' }),
        browser: async (url, kind) => {
          direct++;
          assert.equal(kind, 'owner');
          await approve(new URL(url), 'chat-b');
        },
      });
    existingRuntimes.push(a, b);
    const params = (id) => ({ _meta: { threadId: id } }),
      pa = params('local-chat-a'),
      pb = params('local-chat-b');
    assert.equal((await a.call('link_this_chat', {}, pa)).state, 'pending');
    assert.equal((await b.call('link_this_chat', {}, pb)).state, 'pending');
    await until(
      async () =>
        ['linked', 'online'].includes((await a.call('status', {})).state) &&
        ['linked', 'online'].includes((await b.call('status', {})).state),
      30000,
    );
    const chats = await store.list(owner),
      chatA = chats.find((x) => x.displayName === 'chat-a'),
      chatB = chats.find((x) => x.displayName === 'chat-b');
    assert(chatA && chatB);
    const routeA = `/api/devices/${chatA.deviceId}/bindings/${chatA.id}`,
      bodyA = { sessionId: chatA.sessionId, generation: chatA.generation };
    const cancel = new AbortController(),
      waitA = a.call('wait_for_phone', {}, pa),
      waitB = b.call('wait_for_phone', {}, pb, cancel.signal);
    const sendA = ownerRequest(routeA + '/instructions', {
      ...bodyA,
      instruction: 'Please check the current task',
      requestId: 'chat-first',
    });
    const receipt = await waitA;
    assert.equal(receipt.instruction, 'Please check the current task');
    assert.equal((await sendA).status, 200);
    await assert.rejects(b.call('wait_for_phone', {}, pa));
    assert.deepEqual(
      await a.call('reply_to_phone', { receipt: receipt.receipt, answer: 'The current task is ready.' }, pa),
      { state: 'completed' },
    );
    await assert.rejects(a.call('reply_to_phone', { receipt: receipt.receipt, answer: 'again' }, pa));
    const chatStatus = await until(async () => {
      const r = await ownerRequest(routeA + '/status?' + new URLSearchParams(bodyA));
      if (!r.ok) return false;
      const v = await r.json();
      return v.summary === 'The current task is ready.';
    });
    assert(chatStatus);
    const duplicate = await ownerRequest(routeA + '/instructions', {
      ...bodyA,
      instruction: 'Please check the current task',
      requestId: 'chat-first',
    });
    assert.notEqual(duplicate.status, 200);
    const voiceRoom = voices.room(owner),
      controls = {
        queue: async () => {},
        ...voiceRoom.statusVoiceControls(),
        ...voiceRoom.connectorVoiceControls(),
        ...voiceRoom.sessionVoiceControls(),
      };
    const say = (text) =>
      handleTranscript(new TextEncoder().encode(JSON.stringify({ type: 'transcript', text })), controls);
    const voiceWait = a.call('wait_for_phone', {}, pa),
      voiceSend = say('tell session chat-a on paired to review the follow up');
    const voiceReceipt = await voiceWait;
    assert.equal(voiceReceipt.instruction, 'review the follow up');
    assert.match(await voiceSend, /accepted/i);
    await a.call('reply_to_phone', { receipt: voiceReceipt.receipt, answer: 'The follow up is ready.' }, pa);
    const voiceStatus = await say('check session chat-a on paired');
    assert.match(voiceStatus, /The follow up is ready/i);
    await ownerRequest('/api/devices/' + chatB.deviceId + '/revoke', {});
    const deniedB = await ownerRequest(`/api/devices/${chatB.deviceId}/bindings/${chatB.id}/instructions`, {
      sessionId: chatB.sessionId,
      generation: chatB.generation,
      instruction: 'wrong target',
      requestId: 'denied',
    });
    assert.notEqual(deniedB.status, 200);
    cancel.abort();
    assert.equal((await waitB).state, 'waiting');
    assert.equal(calls, 2);
    assert.equal(setupCount, 3, 'managed and manual setup each launch once');
    assert.equal(direct, 1, 'configured existing chat opens only owner approval');
    assert.equal(approvals, 3, 'reconnect reuses the previous grant');
    console.log('PASS: ' + provider + ' existing chat targeted receipt, answer, replay and revocation');
    console.log('PASS: ' + provider + ' plugin setup, hosted consent, scripted continuity and revocation');
  } finally {
    await plugin?.close();
    for (const runtime of existingRuntimes) await runtime.close();
    await voices?.close();
    for (const server of [ownerServer, deviceServer, providerServer])
      if (server) await new Promise((r) => server.close(r));
    await db.close();
  }
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});

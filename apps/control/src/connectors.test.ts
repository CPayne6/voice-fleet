import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { SessionConnectorError } from '@fleet/core/dist/session-connector';
import { connectorsFromSettings, loadConnectors } from './connectors';

const ENV = 'FLEET_CONNECTORS_FILE';
const token = 'fixture-secret';
const denied = { code: 'denied' };
const linux = { skip: process.platform !== 'linux' };

function configure(t: TestContext, file?: string) {
  const previous = process.env[ENV];
  if (file === undefined) delete process.env[ENV];
  else process.env[ENV] = file;
  t.after(() => {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  });
}

function fileFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'fleet-connector-'));
  const file = join(directory, 'settings.json');
  writeFileSync(file, '{}', { mode: 0o600, flag: 'wx' });
  const files = [file];
  t.after(() => {
    for (const item of files.reverse()) unlinkSync(item);
    rmdirSync(directory);
  });
  return {
    file,
    write: (data: unknown) => writeFileSync(file, JSON.stringify(data)),
    link: () => {
      const link = join(directory, 'settings-link.json');
      symlinkSync(file, link);
      files.push(link);
      return link;
    },
  };
}

function setting(baseUrl = 'https://backend.example.invalid') {
  return {
    name: 'external-work', driver: 'http', baseUrl, token,
    sessions: [{ id: '../opaque/read', alias: 'read-only' }, { id: 'some/opaque+id', alias: 'work-tree', allowFollowUp: true }],
  };
}

async function serve(t: TestContext, handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

test('connectors are disabled by default', t => {
  configure(t);
  assert.equal(loadConnectors().size, 0);
});

test('an explicitly configured relative path is rejected without printing it', t => {
  configure(t, 'path/with/private-name.json');
  assert.throws(loadConnectors, (error: unknown) => {
    assert.ok(error instanceof SessionConnectorError);
    assert.equal(error.code, 'invalid-config');
    assert.doesNotMatch(error.stack ?? '', /private-name/);
    return true;
  });
});

test('rejects readable-by-others configuration, symlinks, and oversized files', linux, t => {
  const fixture = fileFixture(t);
  configure(t, fixture.file);
  fixture.write({ connectors: [] });
  assert.equal(loadConnectors().size, 0);
  chmodSync(fixture.file, 0o644);
  assert.throws(loadConnectors, { code: 'invalid-config' });
  chmodSync(fixture.file, 0o600);
  process.env[ENV] = fixture.link();
  assert.throws(loadConnectors, { code: 'invalid-config' });
  process.env[ENV] = fixture.file;
  fixture.write({ connectors: [], padding: ' '.repeat(64 * 1024) });
  assert.throws(loadConnectors, { code: 'invalid-config' });
});

test('rejects invalid and ambiguous operator scope without disclosing configuration', linux, t => {
  const fixture = fileFixture(t);
  configure(t, fixture.file);
  const valid = setting();
  for (const invalid of [
    { connectors: [valid, valid] },
    { connectors: [{ ...valid, driver: 'aoe' }] },
    { connectors: [{ ...valid, name: 'Not-A-Slug' }] },
    { connectors: [{ ...valid, baseUrl: 'http://backend.example.invalid' }] },
    { connectors: [{ ...valid, sessions: [] }] },
    { connectors: [{ ...valid, sessions: [valid.sessions[0], valid.sessions[0]] }] },
    { connectors: [{ ...valid, sessions: [...valid.sessions, { id: 'other', alias: 'work-tree' }] }] },
    { connectors: [{ ...valid, sessions: [...valid.sessions, { id: 'some/opaque+id', alias: 'other' }] }] },
    { connectors: [{ ...valid, sessions: [{ id: 'valid-id', alias: 'scope', allowFollowUp: 'yes' }] }] },
  ]) {
    fixture.write(invalid);
    assert.throws(loadConnectors, (error: unknown) => {
      assert.ok(error instanceof SessionConnectorError);
      assert.equal(error.code, 'invalid-config');
      assert.doesNotMatch(error.stack ?? '', /fixture-secret|backend\.example/);
      return true;
    });
  }
  writeFileSync(fixture.file, '{"credential":"fixture-secret",');
  assert.throws(loadConnectors, { code: 'invalid-config', message: 'Invalid session connector configuration' });
});

test('AoE configuration allows only a private socket and read-only aliases', linux, async t => {
  const fixture = fileFixture(t);
  configure(t, fixture.file);
  const entry = {
    name: 'private-aoe', driver: 'aoe',
    socketPath: '/private/aoe/api.sock', sessions: [{ id: 'opaque', alias: 'worker' }],
  };
  for (const invalid of [
    { ...entry, token },
    { ...entry, baseUrl: 'https://backend.example.invalid' },
    { ...entry, socketPath: '/private/../aoe/api.sock' },
    { ...entry, sessions: [{ ...entry.sessions[0], allowFollowUp: false }] },
    { ...entry, sessions: [{ ...entry.sessions[0], allowFollowUp: true }] },
    { ...entry, sessions: [{ ...entry.sessions[0], expectedGeneration: 'fixture-generation' }] },
  ]) {
    fixture.write({ connectors: [invalid] });
    assert.throws(loadConnectors, { code: 'invalid-config' });
  }
  fixture.write({ connectors: [entry] });
  const connector = loadConnectors().get('private-aoe');
  assert.ok(connector);
  await assert.rejects(connector.sendFollowUp('opaque', { message: 'fixture', idempotencyKey: 'one' }), denied);
});

test('exposes only exact configured IDs and aliases and allows opt-in follow-up only for running work', linux, async t => {
  const config = fileFixture(t);
  configure(t, config.file);
  const visible = setting().sessions.map(session => session.id);
  const [readOnlyId, writableId] = visible;
  let state = 'running';
  let canFollowUp = true;
  let progressReads = 0;
  let onProgress: (() => void) | undefined;
  const posts: Array<{ sessionId: string; message: string; key: string }> = [];
  const baseUrl = await serve(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== 'Bearer ' + token) {
      response.statusCode = 401;
      response.end('{}');
    } else if (url.pathname === '/v1/sessions') {
      response.end(JSON.stringify({ sessions: [...visible, 'unscoped'].map(id => ({
        id, name: 'untrusted-name', state, canFollowUp,
      })) }));
    } else if (url.pathname === '/v1/sessions/progress') {
      progressReads++;
      onProgress?.();
      response.end(JSON.stringify({ sessionId: url.searchParams.get('sessionId'), state, canFollowUp }));
    } else if (url.pathname === '/v1/sessions/follow-ups') {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        const { sessionId, message } = JSON.parse(body);
        const key = String(request.headers['idempotency-key']);
        posts.push({ sessionId, message, key });
        response.statusCode = 202;
        response.end(JSON.stringify({ sessionId, idempotencyKey: key, requestId: 'accepted' }));
      });
    } else {
      response.statusCode = 404;
      response.end('{}');
    }
  });
  config.write({ connectors: [setting(baseUrl)] });
  const connector = loadConnectors().get('external-work');
  assert.ok(connector);
  assert.deepEqual(await connector.listSessions(), [
    { id: readOnlyId, name: 'read-only', state: 'running', canFollowUp: false },
    { id: writableId, name: 'work-tree', state: 'running', canFollowUp: true },
  ]);
  const followUp = { message: 'Inspect the current checks', idempotencyKey: 'request-key' };
  await assert.rejects(connector.inspectProgress('work-tree'), denied);
  await assert.rejects(connector.inspectProgress('unscoped'), denied);
  await assert.rejects(connector.sendFollowUp('unscoped', followUp), denied);
  await assert.rejects(connector.sendFollowUp(readOnlyId, followUp), denied);
  for (const message of ['Approve the pending request', 'push --force today', 'drop database staging']) {
    await assert.rejects(connector.sendFollowUp(writableId, { ...followUp, message }), denied);
  }
  assert.equal(progressReads, 0);
  assert.equal((await connector.inspectProgress(readOnlyId)).canFollowUp, false);
  for (state of ['waiting', 'idle', 'completed']) {
    assert.equal((await connector.inspectProgress(writableId)).canFollowUp, false);
    await assert.rejects(connector.sendFollowUp(writableId, followUp), denied);
  }
  state = 'running';
  canFollowUp = false;
  await assert.rejects(connector.sendFollowUp(writableId, followUp), denied);
  assert.deepEqual(posts, []);
  canFollowUp = true;
  const message = followUp.message;
  onProgress = () => { followUp.message = 'Approve the pending request'; };
  assert.deepEqual(await connector.sendFollowUp(writableId, followUp),
    { sessionId: writableId, idempotencyKey: 'request-key', requestId: 'accepted' });
  assert.deepEqual(posts, [{ sessionId: writableId, message, key: 'request-key' }]);
});

test('management permits only explicitly enabled provisioning and never sends instructions', async t => {
  let writes = 0;
  const baseUrl = await serve(t, (req, res) => {
    assert.equal(req.url,'/v1/environments/provision');
    assert.equal(req.method,'POST');
    writes++;
    res.writeHead(202,{'Content-Type':'application/json'});
    res.end(JSON.stringify({project:'atlas',name:'build',sessionId:'one',idempotencyKey:'k',requestId:'r'}));
  });
  const entry = {name:'lab',driver:'http-environment',projects:['atlas'],token,baseUrl};
  const aoe = {name:'local',driver:'aoe-environment',socketPath:'/private/aoe/api.sock',
    profile:'default',stateDirectory:'/private/state',projects:[{name:'demo',path:'/work/demo',tool:'codex'}]};
  const connectors = connectorsFromSettings({connectors:[entry,aoe,setting()]});
  assert.equal(connectors.get('external-work')!.provisionSession,undefined);
  const start = {project:'atlas',name:'build',idempotencyKey:'k'};
  for (const config of [entry,aoe]) {
    const connector = connectors.get(config.name)!;
    assert.equal(connector.capabilities!.canProvision,false);
    await assert.rejects(connector.provisionSession!({...start,project:connector.capabilities!.projects[0]}),denied);
  }
  const writer = connectorsFromSettings({connectors:[{...entry,allowProvision:true}]}).get('lab')!;
  assert.deepEqual(await writer.listSessions(),[]);
  await assert.rejects(writer.inspectProgress('id'),denied);
  await assert.rejects(writer.sendFollowUp('id',{message:'hello',idempotencyKey:'k'}),denied);
  await assert.rejects(writer.provisionSession!({...start,project:'other'}),denied);
  await assert.rejects(writer.provisionSession!(Object.assign({message:'hello'},start)),denied);
  assert.equal(writes,0);
  assert.equal((await writer.provisionSession!(start)).sessionId,'one');
  assert.equal(writes,1);
  for (const invalid of [
    {...entry,driver:'http'}, {...entry,name:'paired'}, {...entry,sessions:[]},
    {...entry,projects:[]}, {...entry,projects:['demo','demo']}, {...entry,projects:['../secret']},
    {...entry,allowStart:true}, {...entry,allowFollowUp:true}, {...entry,socketPath:aoe.socketPath},
    {...aoe,driver:'aoe'}, {...aoe,token}, {...aoe,profile:undefined}, {...aoe,projects:['demo']},
    {...aoe,projects:[{...aoe.projects[0],command:'arbitrary'}]}, {...aoe,allowFollowUp:true}, {...aoe,allowStart:true},
  ]) {
    assert.throws(()=>connectorsFromSettings({connectors:[invalid]}),{code:'invalid-config'});
  }
});

test('private environments require an authenticated pinned owner before serving requests', async t => {
  const loader = require('./connectors') as typeof import('./connectors');
  const { createApp } = require('./main') as typeof import('./main');
  t.mock.method(loader, 'loadConnectors', () => connectorsFromSettings({connectors:[{
    name:'lab',driver:'http-environment',projects:['atlas'],token,baseUrl:'https://backend.example.invalid',
  }]}));
  const previous = {CF_ACCESS_TEAM:process.env.CF_ACCESS_TEAM,FLEET_PLUGIN_OWNER_SUB:process.env.FLEET_PLUGIN_OWNER_SUB};
  t.after(() => {
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.CF_ACCESS_TEAM = 'fixture';
  delete process.env.FLEET_PLUGIN_OWNER_SUB;
  const verify = async (value:string) => value;
  await assert.rejects(createApp(undefined,verify), /authenticated pinned owner/);
  process.env.FLEET_PLUGIN_OWNER_SUB = 'owner';
  await assert.rejects(createApp(), /authenticated pinned owner/);
  const {app,io} = await createApp(undefined,verify);
  try {
    await app.listen(0,'127.0.0.1');
    const account = (await app.getUrl()) + '/api/account';
    assert.equal((await fetch(account)).status,401);
    assert.equal((await fetch(account,{headers:{'Cf-Access-Jwt-Assertion':'other'}})).status,403);
    assert.equal((await fetch(account,{headers:{'Cf-Access-Jwt-Assertion':'owner'}})).status,200);
  } finally {
    await io.close();
    await app.close();
  }
});

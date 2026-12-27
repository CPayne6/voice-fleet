import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { SessionConnectorError } from '@fleet/core/dist/session-connector';
import { handleTranscript, type ControlTransport } from '@fleet/voice/dist/commands';
import { VoiceRoom } from './voice-room';
import type { JobStore } from './jobs';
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

test('management is explicit, project-scoped and read-only unless granted', async t => {
  let writes = 0;
  const baseUrl = await serve(t, (req, res) => {
    res.setHeader('Content-Type','application/json');
    if (req.method === 'GET') {
      res.end(JSON.stringify({sessions:[{
        id:'id', name:'build', generation:'g', project:'atlas', state:'running', canFollowUp:true,
      }]}));
      return;
    }
    writes++;
    res.writeHead(202);
    res.end(JSON.stringify({project:'atlas',name:'build',sessionId:'one',idempotencyKey:'k',requestId:'r'}));
  });
  const entry = {name:'lab', driver:'http-environment', projects:['atlas'], token, baseUrl};
  const aoe = {name:'local', driver:'aoe-environment', socketPath:'/private/aoe/api.sock',
    profile:'default', stateDirectory:'/private/state', projects:[{name:'demo',path:'/work/demo',tool:'codex'}]};
  const connectors = connectorsFromSettings({connectors:[entry, aoe, setting()]});
  assert.equal(connectors.get('external-work')!.capabilities, undefined);
  assert.equal(connectors.get('external-work')!.startSession, undefined);
  const start = {project:'atlas',name:'build',message:'inspect changes',idempotencyKey:'k'};
  for (const config of [entry, aoe]) {
    const connector = connectors.get(config.name)!;
    assert.equal(connector.capabilities!.canStart, false);
    assert.equal(connector.capabilities!.canFollowUp, false);
    await assert.rejects(connector.startSession!({...start,project:connector.capabilities!.projects[0]}), denied);
    await assert.rejects(connector.sendFollowUp('id',{...start,expectedGeneration:'g'}), denied);
  }
  assert.equal((await connectors.get('lab')!.listSessions())[0].canFollowUp,false);
  const writer = connectorsFromSettings({connectors:[{...entry,allowStart:true,allowFollowUp:true}]}).get('lab')!;
  for (const message of ['approve this request','drop the database','force push to main']) {
    await assert.rejects(writer.startSession!({...start,message}),denied);
    await assert.rejects(writer.sendFollowUp('id',{...start,message,expectedGeneration:'g'}),denied);
  }
  await assert.rejects(writer.startSession!({...start,project:'other'}),denied);
  await assert.rejects(writer.sendFollowUp('id',start),denied);
  assert.equal(writes,0);
  assert.equal((await writer.startSession!(start)).sessionId,'one');
  assert.equal(writes,1);
  for (const invalid of [
    {...entry,driver:'http'}, {...entry,name:'paired'}, {...entry,sessions:[]},
    {...entry,projects:[]}, {...entry,projects:['demo','demo']}, {...entry,projects:['../secret']},
    {...entry,allowStart:'yes'}, {...entry,allowFollowUp:1}, {...entry,socketPath:aoe.socketPath},
    {...aoe,driver:'aoe'}, {...aoe,token}, {...aoe,profile:undefined}, {...aoe,projects:['demo']},
    {...aoe,projects:[{...aoe.projects[0],command:'arbitrary'}]},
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

test('phone transcripts route a confirmed start and guarded follow-up through the HTTP environment', async t => {
  const row = {id:'s1',name:'build',project:'atlas',generation:'g1',state:'running',canFollowUp:true};
  const writes: unknown[] = [];
  const baseUrl = await serve(t, (req,res) => {
    assert.equal(req.headers.authorization,'Bearer '+token);
    res.setHeader('Content-Type','application/json');
    if (req.method === 'GET') {
      if (req.url === '/v1/sessions') return void res.end(JSON.stringify({sessions:writes.length ? [row] : []}));
      assert.equal(req.url,'/v1/sessions/progress?sessionId=s1');
      return void res.end(JSON.stringify({...row,sessionId:row.id}));
    }
    const idempotencyKey = req.headers['idempotency-key'];
    assert.match(String(idempotencyKey),/^[a-f0-9-]{36}$/);
    let body = '';
    req.setEncoding('utf8').on('data', part => { body += part; });
    req.on('end', () => {
      writes.push([req.url, JSON.parse(body)]);
      res.writeHead(202);
      res.end(JSON.stringify({...row,sessionId:row.id,idempotencyKey,requestId:'r'+writes.length}));
    });
  });
  const connectors = connectorsFromSettings({ connectors: [{
    name:'lab',driver:'http-environment',token,baseUrl,projects:['atlas'],allowStart:true,allowFollowUp:true,
  }] });
  const room = new VoiceRoom({} as JobStore, () => {}, false, undefined, connectors);
  room['sessions'].set('phone', Date.now()+60000);
  const unexpected = async () => { throw Error('Unexpected local command'); };
  const control: ControlTransport = {status:unexpected,queue:unexpected,...room['connectorVoiceControls']()};
  const ask = async (text:string) => (await handleTranscript(
    Buffer.from(JSON.stringify({type:'transcript',text})), control, undefined, 'phone'))!;
  assert.match(await ask('describe environment lab'), /atlas/);
  assert.match(await ask('start agent build on lab for project atlas to check the tests'), /confirm start/);
  assert.equal(writes.length,0);
  assert.match(await ask('confirm start build on lab'), /accepted/);
  assert.match(await ask('confirm start build on lab'), /No matching/);
  assert.match(await ask('check session build on lab'), /running/);
  assert.match(await ask('tell session build on lab to check the layout'), /accepted/);
  assert.deepEqual(writes,[
    ['/v1/sessions',{project:'atlas',name:'build',message:'check the tests'}],
    ['/v1/sessions/guarded-follow-ups',{sessionId:'s1',message:'check the layout',expectedGeneration:'g1'}],
  ]);
});

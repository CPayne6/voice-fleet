'use strict';
// Installed Claude with a disposable profile, actual plugin/relay, and synthetic loopback transport.
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-claude-chat-'));
const plugin = path.join(root, 'plugin'),
  home = path.join(root, 'home'),
  repo = path.join(root, 'repo'),
  record = path.join(root, 'events');
for (const dir of [home, repo]) fs.mkdirSync(dir);
fs.cpSync(path.resolve(__dirname, '../../packages/fleet-connect'), plugin, {
  recursive: true,
  filter: (source) => !source.split(path.sep).includes('node_modules'),
});
fs.renameSync(path.join(plugin, 'plugin-server.cjs'), path.join(plugin, 'actual-server.cjs'));
fs.writeFileSync(
  path.join(plugin, 'plugin-server.cjs'),
  String.raw`
const readline=require('node:readline'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {createServer}=require('./actual-server.cjs'),{claudeIdentity}=require('./claude-existing.cjs'),{createRuntime}=require('./plugin-runtime.cjs'),{load}=require('./state.cjs');
const root=process.env.FLEET_FIXTURE_ROOT,record=process.env.FLEET_FIXTURE_RECORD,id=randomUUID(),bindingId=randomUUID();let descriptor,waiting=false,delivered=false;
const log=(name,value)=>fs.appendFileSync(record,JSON.stringify({name,...(value?{value}:{})})+'\n');
const request=async(route,body)=>{if(route.endsWith('/start')){descriptor=body.bindings[0];return {id,code:'abcd-efgh',expiresAt:new Date(Date.now()+60000).toISOString(),verificationUri:'https://owner.example/device?code=abcd-efgh',intervalSeconds:1};}if(route.endsWith('/poll'))return {status:'approved'};return {id,bindings:[{...descriptor,id:bindingId,grant:'followup'}]};};
const send=async(_base,route,body)=>{if(route.endsWith('/authorize'))return {sessionId:descriptor.sessionId,generation:descriptor.generation,grant:'followup'};if(route.endsWith('/poll-operations')){if(waiting&&!delivered){delivered=true;return {request:{id:'fixture-request',op:'followup',sessionId:descriptor.sessionId,generation:descriptor.generation,message:'fixture-phone-instruction',idempotencyKey:'fixture-key'}};}return {request:null};}if(route.endsWith('/result')){log('receipt',body.result.requestId);return {ok:true};}if(route.endsWith('/events'))return {ok:true};throw Error('unexpected');};
const runtime=createRuntime({stateDirectory:path.join(root,'state'),openBrowser:()=>{},request,send,pollIntervalMs:20});
const link=runtime.linkExisting;runtime.linkExisting=async(input)=>{const result=await link(input);log('linked');return result;};
const wait=runtime.waitExisting;runtime.waitExisting=input=>{waiting=true;return wait(input);};
const reply=runtime.replyExisting;runtime.replyExisting=async(input)=>{const result=await reply(input);const file=fs.readdirSync(path.join(root,'state')).find(x=>x.endsWith('.json'));if(load(path.join(root,'state',file)).bindings[0].lastAnswer!=='fixture-answer')throw Error('not persisted');log('reply');return result;};
const server=createServer({provider:'claude',runtime,identify:async input=>{const value=claudeIdentity(input);if(value){if(fs.realpathSync(value.workspace)!==fs.realpathSync(process.cwd()))throw Error('workspace mismatch');log('identity',value.localIdentity);}return value;},requestSetup:async({workspace})=>({deviceOrigin:'https://device.example',ownerOrigin:'https://owner.example',provider:'claude',workspace,alias:'fixture',shareAnswers:true})});
const rl=readline.createInterface({input:process.stdin});rl.on('line',line=>{void(async()=>{let q;try{q=JSON.parse(line);if(q.id===undefined)return;let result;if(q.method==='initialize')result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}};else if(q.method==='tools/list')result={tools:server.tools};else if(q.method==='tools/call'){try{const value=await server.call(q.params.name,q.params.arguments||{},q.params);result={content:[{type:'text',text:JSON.stringify(value)}]};}catch{log('error');result={isError:true,content:[{type:'text',text:'unavailable'}]};}}else result={};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\n');}catch{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q?.id??null,error:{code:-32603,message:'unavailable'}})+'\n');}})();});rl.on('close',()=>{void server.close();});
`,
);
let calls = 0,
  phase = 'link',
  sawInstruction = false;
function events() {
  try {
    return fs
      .readFileSync(record, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((x) => JSON.parse(x));
  } catch {
    return [];
  }
}
const upstream = http.createServer(async (req, res) => {
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 2000000) throw Error();
    }
    if (req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"input_tokens":10}');
    }
    if (phase === 'linked' || phase === 'wait' || phase === 'reply')
      await new Promise((resolve) => setTimeout(resolve, 150));
    if (body.includes('fixture-phone-instruction')) sawInstruction = true;
    const input = JSON.parse(body),
      rows = events();
    let wanted,
      args = {};
    if (phase === 'link') {
      wanted = 'link_this_chat';
      phase = 'linked';
    } else if (phase === 'linked') {
      if (rows.some((x) => x.name === 'linked')) {
        wanted = 'wait_for_phone';
        phase = 'wait';
      } else wanted = 'status';
    } else if (phase === 'wait') {
      const found = rows.find((x) => x.name === 'receipt');
      if (found) {
        wanted = 'reply_to_phone';
        args = { receipt: found.value, answer: 'fixture-answer' };
        phase = 'reply';
      } else wanted = 'status';
    } else if (phase === 'reply') {
      if (rows.some((x) => x.name === 'reply')) phase = 'done';
      else wanted = 'status';
    }
    const tool = wanted && (input.tools || []).find((x) => String(x.name).endsWith(wanted));
    if (wanted && !tool) throw Error();
    if (++calls > 40) throw Error();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const e = (type, x = {}) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...x }) + '\n\n');
    e('message_start', {
      message: {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-4-6',
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    });
    e('content_block_start', {
      index: 0,
      content_block: wanted
        ? { type: 'tool_use', id: 'toolu_' + calls, name: tool.name, input: {} }
        : { type: 'text', text: '' },
    });
    e('content_block_delta', {
      index: 0,
      delta: wanted
        ? { type: 'input_json_delta', partial_json: JSON.stringify(args) }
        : { type: 'text_delta', text: 'Fixture complete.' },
    });
    e('content_block_stop', { index: 0 });
    e('message_delta', {
      delta: { stop_reason: wanted ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 8 },
    });
    e('message_stop');
    res.end();
  } catch {
    console.error('Fixture provider rejected phase ' + phase);
    res.writeHead(400).end();
  }
});
(async () => {
  let child;
  try {
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const env = {};
    for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT'])
      if (process.env[key]) env[key] = process.env[key];
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
      ANTHROPIC_AUTH_TOKEN: 'fixture-only',
      FLEET_FIXTURE_ROOT: root,
      FLEET_FIXTURE_RECORD: record,
      CI: '1',
      HTTP_PROXY: 'http://127.0.0.1:1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: '127.0.0.1,localhost',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_AUTOUPDATER: '1',
    });
    child = spawn(
      process.platform === 'win32' ? 'claude.exe' : 'claude',
      [
        '-p',
        '--plugin-dir',
        plugin,
        '--allowedTools',
        'mcp__plugin_fleet-connect_fleet-connect__link_this_chat,mcp__plugin_fleet-connect_fleet-connect__wait_for_phone,mcp__plugin_fleet-connect_fleet-connect__reply_to_phone,mcp__plugin_fleet-connect_fleet-connect__status',
        '--verbose',
        '--output-format',
        'stream-json',
      ],
      { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
    );
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (Buffer.byteLength(output) > 1000000) child.kill();
    });
    child.stdin.end('Use the fixture tools.');
    const timer = setTimeout(() => child.kill(), 90000);
    const [code] = await once(child, 'exit');
    clearTimeout(timer);
    const rows = events(),
      init = output
        .split('\n')
        .filter(Boolean)
        .map((x) => JSON.parse(x))
        .find((x) => x.type === 'system' && x.subtype === 'init');
    if (
      code !== 0 ||
      !init ||
      !rows.some((x) => x.name === 'linked') ||
      !rows.some((x) => x.name === 'receipt') ||
      !rows.some((x) => x.name === 'reply') ||
      !sawInstruction ||
      rows.filter((x) => x.name === 'identity').length < 3 ||
      rows.some((x) => x.name === 'error') ||
      rows.filter((x) => x.name === 'identity').some((x) => x.value !== 'claude:' + init.session_id)
    )
      throw Error(
        'Cooperative path not verified: code=' +
          code +
          ', phase=' +
          phase +
          ', stages=' +
          rows.map((x) => x.name).join(',') +
          ', init=' +
          Boolean(init) +
          ', events=' +
          output
            .split('\n')
            .filter(Boolean)
            .map((x) => {
              try {
                const y = JSON.parse(x);
                return y.type + ':' + (y.subtype || '');
              } catch {
                return 'invalid';
              }
            })
            .join(','),
      );
    console.log(
      'PASS: installed Claude linked, waited and replied through the actual plugin and relay using fixture transport.',
    );
  } catch (error) {
    console.error('FAIL: ' + error.message);
    process.exitCode = 1;
  } finally {
    child?.kill();
    upstream.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
})();

'use strict';

// Executed only by the clean-profile check. No credentials, live accounts or tool calls.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const home = process.env.HOME;
assert(home && path.basename(home) === 'home' && path.basename(path.dirname(home)).startsWith('fleet-claude-check-'));
assert.equal(path.dirname(path.dirname(home)), path.resolve(require('node:os').tmpdir()));
assert.equal(process.cwd(), path.join(path.dirname(home), 'repo'));
assert.equal(process.env.CLAUDE_CONFIG_DIR, path.join(home, '.claude'));
const skill = fs.readFileSync('packages/fleet-connect/skills/fleet-manager/SKILL.md','utf8')
  .replace(/\r\n/g,'\n').split('---')[2].trim();
let requests = [];
const discovered = new Map();
const upstream = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 2_000_000) return res.writeHead(413).end();
  }
  if (req.url.includes('count_tokens')) {
    res.writeHead(200, {'content-type':'application/json'}).end('{"input_tokens":10}');
    return;
  }
  let input;
  try { input = JSON.parse(body); } catch { return res.writeHead(400).end(); }
  requests.push(JSON.stringify([input.system, input.messages]));
  const prefix='mcp__plugin_fleet-connect_fleet-connect__';
  for (const tool of input.tools || []) {
    if (tool.name?.startsWith(prefix)) discovered.set(tool.name.slice(prefix.length),tool.input_schema?.properties);
  }
  const event = (type, fields) => 'event: ' + type + '\ndata: ' + JSON.stringify({type,...fields}) + '\n\n';
  res.writeHead(200, {'content-type':'text/event-stream'}).end(
    event('message_start',{message:{id:'msg_test',type:'message',role:'assistant',model:input.model,
      content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:0}}}) +
    event('content_block_start',{index:0,content_block:{type:'text',text:''}}) +
    event('content_block_delta',{index:0,delta:{type:'text_delta',text:'Fixture received.'}}) +
    event('content_block_stop',{index:0}) +
    event('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:2}}) +
    event('message_stop',{}));
});
(async () => {
  try {
    upstream.listen(0, '127.0.0.1');
    await once(upstream,'listening');
    const env = { ...process.env, ANTHROPIC_BASE_URL:'http://127.0.0.1:' + upstream.address().port,
      ANTHROPIC_AUTH_TOKEN:'fixture-only', ENABLE_TOOL_SEARCH:'false' };
    for (const explicit of [false,true]) {
      requests = [];
      const child = spawn(process.platform === 'win32' ? 'claude.exe' : 'claude', ['-p','--no-session-persistence'],
        {env, stdio:['pipe','ignore','ignore'], windowsHide:true, timeout:30000});
      child.stdin.end((explicit ? '/fleet-connect:fleet-manager ' : '') + 'Which project is working on the login form?');
      const [code] = await once(child,'exit');
      assert.equal(code,0);
      assert(requests.length > 0);
      const loaded = requests.some(body => body.includes(JSON.stringify(skill).slice(1,-1)));
      assert.equal(loaded, explicit, 'Manager profile should load only for an explicit invocation');
    }
    assert.deepEqual([...discovered.keys()].sort(), ['check_delegation', 'connect', 'delegate_to_agent', 'disconnect', 'link_this_chat', 'list_delegates', 'reply_to_phone', 'status', 'wait_for_phone']);
    const listen=discovered.get('wait_for_phone');
    assert.equal(listen.listenMinutes.maximum,60);
    assert.equal(listen.continueListening.type,'boolean');
    assert.equal(listen.stop.type,'boolean');
    assert.equal(discovered.get('connect').manager.type,'boolean');
    console.log('PASS: Claude discovered all nine tools with continuous listening and manager mode, and loaded the profile only on request.');
  } finally {
    upstream.closeAllConnections();
    upstream.close();
  }
})().catch(error => {console.error(error.message); process.exitCode = 1;});

// Real coding CLIs, local gateway, deterministic provider streams. No user profile.
const http = require('node:http');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {mkdtemp, mkdir, rm, readFile} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {spawn, execFileSync} = require('node:child_process');
const {createGateway} = require('../gateway/server');
const {invocation} = require('../../apps/runner/dist/provider');
const {parseResult} = require('../../apps/runner/dist/worker');

function stream(res, claude, text, edit) {
  res.writeHead(200, {'content-type':'text/event-stream','cache-control':'no-store'});
  let sequence_number = 0;
  function event(type,body={}) {
    const payload={type,...body};
    if (!claude) payload.sequence_number=sequence_number++;
    res.write('event: '+type+'\ndata: '+JSON.stringify(payload)+'\n\n');
  }
  if (claude) {
    event('message_start',{message:{id:'msg_local',type:'message',role:'assistant',content:[],model:'claude-sonnet-4-6',stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:1}}});
    event('content_block_start',{index:0,content_block:edit
      ? {type:'tool_use',id:edit.id,name:edit.name,input:{}} : {type:'text',text:''}});
    event('content_block_delta',{index:0,delta:edit
      ? {type:'input_json_delta',partial_json:JSON.stringify(edit.input)} : {type:'text_delta',text}});
    event('content_block_stop',{index:0});
    event('message_delta',{delta:{stop_reason:edit?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:8}});
    event('message_stop');
  } else {
    const response={id:'resp_'+Date.now(),object:'response',created_at:1700000000,status:'in_progress',output:[]};
    const item=edit ? {id:'ctc_'+Date.now(),type:'custom_tool_call',call_id:edit.id,name:'apply_patch',input:'',status:'in_progress'}
      : {id:'msg_'+Date.now(),type:'message',role:'assistant',status:'in_progress',content:[]};
    event('response.created',{response});
    event('response.output_item.added',{output_index:0,item});
    if (!edit) event('response.output_text.delta',{item_id:item.id,output_index:0,content_index:0,delta:text});
    item.status='completed';
    if (edit) item.input=edit.patch;
    else item.content=[{type:'output_text',text,annotations:[]}];
    event('response.output_item.done',{output_index:0,item});
    event('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:8,total_tokens:18}}});
  }
  res.end();
}

async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}
async function scriptedSession(provider,signal,bundle,_settings,gatewayOnly=false) {
  assert.ok(['claude','codex'].includes(provider));
  const root=await mkdtemp(join(tmpdir(),'fleet-client-'));
  const cwd=join(root,'repo');
  const claude=provider==='claude';
  let history=false;
  let calls=0;
  const issued=new Set();
  const diagnostics = new Set();
  function classify(value, target = diagnostics) {
    if (/bubblewrap|\bbwrap\b/i.test(value)) target.add('bubblewrap');
    if (/operation not permitted/i.test(value)) target.add('operation-not-permitted');
    if (/no such file or directory|\bENOENT\b/i.test(value)) target.add('missing-executable-or-file');
    if (/permission denied|\bEACCES\b/i.test(value)) target.add('permission-denied');
    if (/tool.{0,30}(failed|error)|(?:failed|error).{0,30}tool/i.test(value)) target.add('failed-tool-call');
    if (/user namespace|unprivileged.{0,30}namespace|newuidmap|newgidmap/i.test(value)) target.add('user-namespace');
    if (/seccomp|sandbox.{0,30}(denied|failed|unavailable)/i.test(value)) target.add('sandbox-failure');
    if (/read.only file system|\bEROFS\b/i.test(value)) target.add('read-only-filesystem');
    if (/no passwd entry|user not found|unknown user|failed to get user/i.test(value)) target.add('unknown-user');
    if (/failed to apply patch|invalid patch|patch.{0,30}(failed|rejected)/i.test(value)) target.add('patch-rejected');
    if (/os error 2|executable file not found|not found in \$PATH/i.test(value)) target.add('missing-executable-or-file');
    if (/apply.patch verification failed/i.test(value)) target.add('apply-patch-verification');
    if (/failed to (?:initialize|initialise|start|execute|exec|launch).{0,50}sandbox|sandbox.{0,50}(?:initialization|initialisation).{0,30}failed/i.test(value)) target.add('sandbox-initialization');
    if (/unsupported.{0,50}(?:namespace|filesystem)|(?:namespace|filesystem).{0,50}unsupported/i.test(value)) target.add('unsupported-namespaced-filesystem');
    if (/landlock/i.test(value)) target.add('landlock');
    if (/cannot write outside|outside.{0,30}(?:workspace|writable)/i.test(value)) target.add('outside-workspace');
  }
  const path=join(gatewayOnly?'/workspace/project':cwd,'fixture.txt');
  const upstream=http.createServer(async (req,res)=>{
    const parts=[];
    for await (const part of req) parts.push(part);
    const body=Buffer.concat(parts).toString();
    // Inspect only tool results for calls emitted by this fixture; never log input.
    if (!claude) {
      try {
        const data = JSON.parse(body);
        if (Array.isArray(data.input)) for (const item of data.input) {
          if (item?.type !== 'custom_tool_call_output' || !['call_first','call_second'].includes(item.call_id) || !issued.has(item.call_id)) continue;
          const found = new Set();
          classify(typeof item.output === 'string' ? item.output : JSON.stringify(item.output), found);
          for (const label of found) diagnostics.add(label);
          if (gatewayOnly) console.log('FIXTURE_TOOL_DIAGNOSTIC: '+([...found].sort().join(',') || 'unclassified'));
        }
      } catch { /* A malformed request has no usable tool result. */ }
    }
    const expected=claude ? req.headers['x-api-key'] : req.headers.authorization;
    if (expected!==(claude?'fixture-key':'Bearer fixture-key')) {res.writeHead(401).end();return;}
    if (req.url.includes('count_tokens')) {res.end('{"input_tokens":10}');return;}
    const resumed=body.includes('second-turn-849');
    if (resumed && body.includes('first-turn-283')) history=true;
    calls++;
    const id=resumed?'call_second':'call_first';
    let edit;
    if (!issued.has(id) && (resumed || body.includes('first-turn-283'))) {
      issued.add(id);
      edit={id,name:resumed?'Edit':'Write',
        input:resumed?{file_path:path,old_string:'original',new_string:'corrected'}:{file_path:path,content:'original\n'},
        patch:resumed?'*** Begin Patch\n*** Update File: fixture.txt\n@@\n-original\n+corrected\n*** End Patch\n'
          :'*** Begin Patch\n*** Add File: fixture.txt\n+original\n*** End Patch\n'};
    }
    stream(res,claude,resumed?(history?'correction received':'missing context'):'first reply',edit);
  });
  const port=await listen(upstream);
  const gateway=createGateway({readSecret:()=> 'fixture-key',
    request:(options,cb)=>http.request({...options,hostname:'127.0.0.1',port},cb)});
  async function close() {
    gateway.close(); upstream.close();
    await rm(root,{recursive:true,force:true,maxRetries:4});
  }
  try {
    if (gatewayOnly) {
      gateway.listen(8080,'0.0.0.0');
      await once(gateway,'listening');
      console.log('Fixture gateway ready');
      return {close};
    }
    const base='http://127.0.0.1:'+await listen(gateway);
    await mkdir(cwd);
    const home=join(root,'home');
    await mkdir(home);
    const env={PATH:process.env.PATH,SYSTEMROOT:process.env.SYSTEMROOT,COMSPEC:process.env.COMSPEC,
      HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TEMP:root,TMP:root,
      CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,CI:'1',NO_PROXY:'localhost,127.0.0.1',
      HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
    const git=(...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8'});
    if (bundle) git('clone','-q',bundle,'.');
    else git('init','-q');
    let resume=false;
    return {close, async turn(prompt) {
      assert.ok(prompt.trim());
      const config=invocation(provider,resume,base);
      const [program,...args]=config.args;
      if(!claude && process.platform==='win32') args.unshift('-c','windows.sandbox="unelevated"');
      const child=spawn(program,args,{env:{...env,...config.env},cwd,windowsHide:true,timeout:30000,signal});
      let output='', errors='';
      child.stdout.on('data',b=>output+=b);
      child.stderr.on('data',b=>errors+=b);
      child.stdin.on('error',()=>{});
      child.stdin.end((resume?'second-turn-849: ':'first-turn-283: ')+prompt);
      const [code]=await once(child,'close');
      classify(errors); classify(output);
      if(code!==0) throw Error(provider+' exit '+code+' after '+calls+' local requests; diagnostics: '+[...diagnostics].join(', '));
      const result=parseResult(provider,output);
      assert.equal(result,resume?'correction received':'first reply');
      let file;
      try { file = await readFile(path,'utf8'); }
      catch {
        // Only report event categories, never command output, prompts or credentials.
        const events = output.split('\n').flatMap(line => {
          try {
            const item = JSON.parse(line);
            const type = ['thread.started','turn.started','turn.completed','turn.failed','item.started','item.completed','error'].includes(item.type) ? item.type : 'other';
            const kind = ['file_change','agent_message','command_execution'].includes(item.item?.type) ? ':' + item.item.type : '';
            const status = ['failed','completed','in_progress'].includes(item.item?.status) ? ':' + item.item.status : '';
            return [type + kind + status];
          } catch { return []; }
        }).filter(value => /^[a-z_.:]+$/.test(value)).slice(-20);
        let user = 'user-unknown';
        try { require('node:os').userInfo(); user = 'user-present'; } catch { /* Numeric UID has no passwd entry. */ }
        throw Error(provider+' did not produce the expected fixture file; '+user+'; event categories: '+events.join(', ')+'; diagnostics: '+[...diagnostics].join(', '));
      }
      assert.equal(file.trim(),resume?'corrected':'original');
      if (resume) assert.equal(history,true,'Follow-up did not carry original context');
      resume=true;
      git('add','--','fixture.txt');
      const patch=git('diff','--cached','--no-ext-diff','--no-renames','--binary','--','fixture.txt');
      return JSON.stringify({result,patch,check:'passed'});
    }};
  } catch(error) {await close();throw error;}
}
async function check(provider) {
  const session=await scriptedSession(provider);
  try {
    await session.turn('Write original to fixture.txt');
    await session.turn('Change fixture.txt to corrected');
    console.log(provider+': created and corrected a file through the local gateway');
  } finally {await session.close();}
}
module.exports={scriptedSession};
if(require.main===module && process.argv[2]==='--fixture-gateway') {
  scriptedSession(process.argv[3],undefined,undefined,undefined,true).catch(error=>{console.error(error);process.exitCode=1;});
} else if(require.main===module) Promise.allSettled(['claude','codex'].map(check)).then(results=>{
  for(const result of results) if(result.status==='rejected'){console.error(result.reason);process.exitCode=1;}
});

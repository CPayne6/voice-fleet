'use strict';
// Scripted local responses only; no real provider credentials or network service.
const http=require('node:http'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn,execFileSync}=require('node:child_process');const {once}=require('node:events');const {providerFor}=require('../../packages/fleet-connect/session.cjs');const {createEditCapability}=require('../../packages/fleet-connect/workspace-edits.cjs');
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


function launchFor(provider,home,base){return (bin,args,options)=>{const env={...options.env,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,CI:'1',NO_PROXY:'localhost,127.0.0.1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};if(provider==='claude')Object.assign(env,{ANTHROPIC_BASE_URL:base,ANTHROPIC_AUTH_TOKEN:'fixture-key',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1'});else{env.CODEX_API_KEY='fixture-key';args=[...args.slice(0,1),'-c','model_provider="fleet"','-c','model_providers.fleet.name="Fleet"','-c','model_providers.fleet.wire_api="responses"','-c','model_providers.fleet.env_key="CODEX_API_KEY"','-c','model_providers.fleet.supports_websockets=false','-c','model_providers.fleet.base_url='+JSON.stringify(base+'/v1'),...args.slice(1)];if(process.platform==='win32')args.splice(1,0,'-c','windows.sandbox="unelevated"');}return spawn(bin,args,{...options,env});};}
async function turn(provider,root,base,phase){const file=path.join(root,'session.json');const workspace=fs.realpathSync(path.join(root,'repo'));const state=phase==='first'?{id:'fixture-binding',sessionId:'fixture-session',generation:'fixture-generation',provider,workspace,grant:'followup',allowEdits:true}:JSON.parse(fs.readFileSync(file,'utf8'));const old=state.providerId;const persist=value=>fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});const edit=createEditCapability({workspace,connectionId:state.id,allowEdits:true,grant:'followup',authorize:async()=>true,loadOwnership:async()=>state.workspaceOwnership||{},saveOwnership:async({files,expected})=>{assert.deepEqual(state.workspaceOwnership||{},expected);state.workspaceOwnership=files;persist(state);return true;}});const adapter=providerFor(state,persist,launchFor(provider,path.join(root,'home'),base),()=>{},undefined,edit);const receipt=await adapter.acceptIfGeneration({sessionId:state.sessionId,expectedGeneration:state.generation,message:phase==='first'?'first-turn-283':'second-turn-849',idempotencyKey:phase});assert.equal(receipt.kind,'accepted');for(let n=0;n<600&&state.requests[phase].status==='running';n++)await new Promise(resolve=>setTimeout(resolve,100));assert.equal(state.requests[phase].status,'completed');assert.match(state.lastEditStatus,/Workspace edit checked: 1 file/);if(old)assert.equal(state.providerId,old);assert(state.providerId);}

async function childTurn(provider,root,base,phase){const {fork}=require('node:child_process');const env={};for(const key of ['PATH','SYSTEMROOT','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];const child=fork(__filename,['--turn',provider,root,base,phase],{env,stdio:['ignore','ignore','inherit','ipc']});const [code]=await once(child,'exit');assert.equal(code,0,'connector turn failed');}
async function check(provider){const root=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-continuity-')),home=path.join(root,'home'),workspace=path.join(root,'repo');fs.mkdirSync(home);fs.mkdirSync(workspace);execFileSync('git',['init','-q'],{cwd:workspace});fs.writeFileSync(path.join(workspace,'app.js'),'const answer = 1;\n');execFileSync('git',['add','app.js'],{cwd:workspace});execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture'],{cwd:workspace});let calls=0,history=false;const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;if(body.length>2000000){res.writeHead(413).end();return;}if(req.url.includes('count_tokens')){res.end('{"input_tokens":10}');return;}calls++;const resumed=body.includes('second-turn-849');if(resumed&&body.includes('first-turn-283'))history=true;const proposal={type:'fleet.workspace-edits.v1',changes:[{path:'app.js',before:resumed?'answer = 2':'answer = 1',after:resumed?'answer = 3':'answer = 2'}]};stream(res,provider==='claude',JSON.stringify(proposal));});server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;try{await childTurn(provider,root,base,'first');assert.equal(fs.readFileSync(path.join(workspace,'app.js'),'utf8'),'const answer = 2;\n');await childTurn(provider,root,base,'second');assert.equal(fs.readFileSync(path.join(workspace,'app.js'),'utf8'),'const answer = 3;\n');assert(history,'Prior prompt missing from resumed provider request');console.log(provider+': checked edit and correction after connector restart; previous context present ('+calls+' local requests)');}finally{await new Promise(resolve=>server.close(resolve));try{fs.rmSync(root,{recursive:true,force:true,maxRetries:30,retryDelay:200});}catch(error){if(error.code!=='EBUSY')throw error;console.error('Temporary fixture remains busy; remove after CLI exits.');}}}
if(require.main===module){
 if(process.argv[2]==='--turn')turn(...process.argv.slice(3)).catch(error=>{console.error(error.message);process.exitCode=1});else (async()=>{for(const provider of ['claude','codex'])await check(provider)})().catch(error=>{console.error(error.message);process.exitCode=1});
}
module.exports={stream,launchFor};

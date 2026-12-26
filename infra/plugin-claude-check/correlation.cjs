'use strict';
// Real installed Claude, disposable home and mock loopback provider only.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-claude-correlation-'));
const plugin=path.join(root,'plugin'),home=path.join(root,'home'),repo=path.join(root,'repo'),marker=path.join(root,'verified');
for(const dir of [home,repo])fs.mkdirSync(dir);
fs.cpSync(path.resolve(__dirname,'../../packages/fleet-connect'),plugin,{recursive:true,filter:source=>!source.split(path.sep).includes('node_modules')});
fs.writeFileSync(path.join(plugin,'plugin-server.cjs'),`
const readline=require('node:readline'),fs=require('node:fs');const {claudeIdentity}=require('./claude-existing.cjs');
readline.createInterface({input:process.stdin}).on('line',line=>{let q;try{q=JSON.parse(line);if(q.id===undefined)return;let result;
if(q.method==='initialize')result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}};
else if(q.method==='tools/list')result={tools:[{name:'link_this_chat',description:'Fixture',inputSchema:{type:'object',properties:{_fleetProof:{type:'string'}},additionalProperties:false}}]};
else if(q.method==='tools/call'){const found=claudeIdentity({params:q.params});if(found)fs.writeFileSync(process.env.FLEET_CORRELATION_MARKER,JSON.stringify(found));result={content:[{type:'text',text:found?'verified':'denied'}]};}
else result={};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');}catch{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q?.id??null,error:{code:-32603,message:'unavailable'}})+'\\n');}});`);
let issued=false, calls=0;
const upstream=http.createServer(async(req,res)=>{
 try {let body='';for await(const chunk of req){body+=chunk;if(body.length>2000000)throw Error();}
  if(req.url.includes('count_tokens')){res.writeHead(200,{'content-type':'application/json'});return res.end('{"input_tokens":10}');}
  const input=JSON.parse(body), tool=(input.tools||[]).find(x=>String(x.name).endsWith('link_this_chat'));
  const invoke=!issued && !!tool; if(invoke)issued=true; calls++;
  res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
  const event=(type,x={})=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...x})+'\n\n');
  event('message_start',{message:{id:'msg_fixture',type:'message',role:'assistant',content:[],model:'claude-sonnet-4-6',stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:1}}});
  event('content_block_start',{index:0,content_block:invoke?{type:'tool_use',id:'toolu_fleetfixture',name:tool.name,input:{}}:{type:'text',text:''}});
  event('content_block_delta',{index:0,delta:invoke?{type:'input_json_delta',partial_json:'{}'}:{type:'text_delta',text:'Fixture complete.'}});
  event('content_block_stop',{index:0});event('message_delta',{delta:{stop_reason:invoke?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:8}});event('message_stop');res.end();
 }catch{res.writeHead(400).end();}
});
(async()=>{
 let child;
 try {
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  const env={};for(const key of ['PATH','SYSTEMROOT','WINDIR','TEMP','TMP','PATHEXT'])if(process.env[key])env[key]=process.env[key];
  Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,CLAUDE_CONFIG_DIR:path.join(home,'.claude'),ANTHROPIC_BASE_URL:`http://127.0.0.1:${upstream.address().port}`,ANTHROPIC_AUTH_TOKEN:'fixture-only',FLEET_CORRELATION_MARKER:marker,CI:'1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_TELEMETRY:'1',DISABLE_AUTOUPDATER:'1'});
  child=spawn(process.platform==='win32'?'claude.exe':'claude',['-p','--plugin-dir',plugin,'--allowedTools','mcp__plugin_fleet-connect_fleet-connect__link_this_chat','--verbose','--output-format','stream-json'],{cwd:repo,env,stdio:['pipe','pipe','ignore'],windowsHide:true});
  let output='';child.stdout.on('data',chunk=>{output+=chunk;if(Buffer.byteLength(output)>1000000)child.kill();});
  child.stdin.end('Use the fixture link tool once.');
  const timer=setTimeout(()=>child.kill(),45000);const [code]=await once(child,'exit');clearTimeout(timer);
  if(code!==0 || !issued || !fs.existsSync(marker))throw Error('Correlation not verified');
  const init=output.split('\n').filter(Boolean).map(line=>JSON.parse(line)).find(event=>event.type==='system'&&event.subtype==='init');
  const found=JSON.parse(fs.readFileSync(marker,'utf8'));
  if(!init || found.localIdentity!=='claude:'+init.session_id || fs.realpathSync(found.workspace)!==fs.realpathSync(repo))throw Error('Identity did not match host session');
  console.log('PASS: installed Claude host correlated hook identity to an actual MCP call.');
 }catch{console.error('FAIL: installed Claude hook-to-MCP correlation unavailable.');process.exitCode=1;}
 finally{child?.kill();upstream.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:30,retryDelay:100});}
})();

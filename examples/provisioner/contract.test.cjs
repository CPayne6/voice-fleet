'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const {once} = require('node:events');
const {AoeEnvironment} = require('../../packages/fleet/dist/aoe-environment');
const {HttpSessionConnector} = require('../../packages/fleet/dist/session-connector');
const {checkLauncher} = require('./contract.cjs');
const {provisioner} = require('./http.cjs');

async function listen(t,handler,path) {
  const server = http.createServer(handler);
  if (path) server.listen(path);
  else server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return server.address();
}

test('HTTP scratch launcher implements the empty environment contract',async t=>{
  const token = randomUUID();
  const environment = {projects:['atlas'],canProvision:true,canStart:false,canFollowUp:false};
  const scratch = new Map();
  const handler = provisioner({
    authenticate:async input => input === token && {account:'fixture',version:'v1',...environment},
    // In-memory, synchronous allocation only. No child process or repository access.
    createOnce:({account,version,project,name,idempotencyKey})=>{
      const key = JSON.stringify([account,version,idempotencyKey]);
      const existing = scratch.get(key);
      if (existing) return existing.name === name && existing.project === project ? existing : null;
      const row = {name,project,sessionId:randomUUID(),requestId:randomUUID(),files:new Map()};
      scratch.set(key,row);
      return row;
    },
  });
  const {port} = await listen(t,handler);
  const baseUrl = 'http://127.0.0.1:'+port;
  const post = (body,credential=token)=>fetch(baseUrl+'/v1/environments/provision',{
    method:'POST',headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json','Idempotency-Key':'probe'},
    body:JSON.stringify(body),
  }).then(res=>res.status);
  const body = {name:'scout',project:'atlas'};
  assert.equal(await post(body,'unapproved'),401);
  assert.equal(await post({...body,message:'check tests'}),400);
  assert.equal(await post({...body,project:'unapproved'}),403);
  await checkLauncher({fresh:()=>new HttpSessionConnector({baseUrl,token,environment}),creations:()=>scratch.size});
  assert.equal([...scratch.values()][0].files.size,0);
});

test('AoE structured daemon fixture implements the same empty environment contract',async t=>{
  const windows = process.platform === 'win32';
  const directory = windows ? '/private/fixture' : await fs.realpath(await fs.mkdtemp('/tmp/fleet-launch-'));
  const socketPath = directory+'/daemon.sock', stateDirectory = directory+'/ledger', path = directory+'/atlas';
  if (!windows) {
    t.after(()=>fs.rm(directory,{recursive:true,force:true}));
    await fs.mkdir(stateDirectory,{mode:0o700});
    await fs.mkdir(path);
  }
  const created = [];
  const address = await listen(t,async(req,res)=>{
    const reply = (status,data)=>{
      res.writeHead(status,{'Content-Type':'application/json','AoE-Runtime-Epoch':'fixture','AoE-Runtime-Revision':'1'});
      res.end(JSON.stringify(data));
    };
    // An eventually consistent list forces the reservation ledger to handle retries.
    if (req.method==='GET' && req.url==='/api/sessions?state=live') return reply(200,{sessions:[]});
    if (req.method!=='POST' || req.url!=='/api/sessions') return reply(404,{});
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    created.push(body);
    reply(201,{...body,id:'fixture-id',project_path:path,yolo_mode:false,status:'Idle'});
  },windows ? undefined : socketPath);
  if (!windows) await fs.chmod(socketPath,0o600);
  else {
    // Windows lacks the POSIX owner/mode API. Redirect only this test's Unix socket
    // request to our real loopback server and emulate exclusive marker creation.
    const markers = new Set();
    t.mock.method(os,'userInfo',()=>({uid:1000}));
    t.mock.method(fs,'realpath',async value=>value);
    t.mock.method(fs,'lstat',async value=>value===socketPath
      ? {uid:1000,mode:0o600,isSocket:()=>true}
      : {uid:1000,mode:0o700,isDirectory:()=>[directory,path,stateDirectory].includes(value)});
    t.mock.method(fs,'open',async (value,flags,mode)=>{
      assert.ok(value.startsWith(stateDirectory+'/'));
      assert.equal(flags,'wx');
      assert.equal(mode,0o600);
      if (markers.has(value)) throw Object.assign(Error(),{code:'EEXIST'});
      markers.add(value);
      return {close:async()=>{}};
    });
    for (const method of ['get','request']) {
      const original = http[method];
      t.mock.method(http,method,({socketPath:target,...options},callback)=>{
        assert.equal(target,socketPath);
        return original({...options,host:'127.0.0.1',port:address.port},callback);
      });
    }
  }
  await checkLauncher({
    fresh:()=>new AoeEnvironment({socketPath,stateDirectory,profile:'fixture',allowProvision:true,
      projects:[{name:'atlas',path,tool:'codex'}]}),
    creations:()=>created.length,
  });
  assert.match(created[0].idempotency_key,/^[a-f0-9]{64}$/);
  assert.deepEqual(created[0],{title:'scout',title_typed:true,path,view:'structured',tool:'codex',agent_name:'codex',
    profile:'fixture',idempotency_key:created[0].idempotency_key});
});

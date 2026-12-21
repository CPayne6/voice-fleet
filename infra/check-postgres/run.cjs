'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool, Client } = require('../../apps/control/node_modules/pg');
const { WorkerListener } = require('../../apps/control/dist/listener');
const { JobStore } = require('../../apps/control/dist/jobs');
const { ApprovalStore } = require('../../apps/control/dist/approvals');
const { createApp } = require('../../apps/control/dist/main');
const { io:connect } = require('../../apps/control/node_modules/socket.io-client');

async function main() {
  assert.equal(process.env.PGHOST,'127.0.0.1');
  assert.equal(process.env.PGDATABASE,'fleet_ci');
  const pool = new Pool();
  const identity='test.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+60})).toString('base64url')+'.test';
  const verify=async token=>{assert.equal(token,identity);return 'test@example.invalid';};
  let app,io,socket,client;
  let notifications=0;
  const listener = new WorkerListener(()=>io.emit('jobs:changed'),()=>{
    client=new Client();
    client.on('notification',()=>notifications++);
    return client;
  });
  const worker = spawn(process.execPath, ['apps/control/dist/worker-main.js'], {
    env: { ...process.env, FLEET_WORKER_MODE: 'fixture', FLEET_CONCURRENCY: '1' },
    stdio: process.platform==='win32' ? ['ignore','pipe','pipe','ipc'] : ['ignore','pipe','pipe'],
  });
  let output = '';
  worker.stdout.on('data', chunk => { output += chunk.toString(); });
  worker.stderr.on('data', chunk => { output += chunk.toString(); });
  let exited;
  worker.on('exit', (code, signal) => { exited = { code, signal }; });
  try {
    const deadline = Date.now() + 30000;
    while (true) {
      if (exited) throw Error(`Worker exited during startup: ${JSON.stringify(exited)} ${output}`);
      const result = await pool.query("SELECT to_regclass('operations.jobs') AS jobs, to_regclass('operations.migrations') AS migrations");
      if (result.rows[0].jobs && result.rows[0].migrations) break;
      if (Date.now() > deadline) throw Error('Worker migrations timed out');
      await delay(100);
    }
    ({app,io}=await createApp(new JobStore(pool),verify,'disabled',new ApprovalStore(pool)));
    await app.listen(0,'127.0.0.1');
    const base=await app.getUrl();
    const headers={'Cf-Access-Jwt-Assertion':identity,'Content-Type':'application/json'};
    assert.equal((await fetch(base+'/api/jobs')).status,401);
    socket=connect(base,{extraHeaders:headers,transports:['websocket'],reconnection:false});
    await new Promise((resolve,reject)=>socket.once('connect',resolve).once('connect_error',reject));
    let refreshes=0;
    socket.on('jobs:changed',()=>refreshes++);
    listener.start();
    for(let i=0;i<100 && !refreshes;i++) await delay(25);
    assert.equal(refreshes,1);
    await client.end();
    for(let i=0;i<100 && refreshes<2;i++) await delay(25);
    assert.equal(refreshes,2,'refresh after PostgreSQL reconnect');
    const runners = await (await fetch(base+'/api/worker',{headers})).json();
    assert.deepEqual(runners.runners,[{provider:'fixture',slots:1}]);
    const post=async(path,body)=>{
      const result=await fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});
      assert.ok(result.ok,path+' returned '+result.status);
      return result.json();
    };
    const request = {requestId:randomUUID(),goal:'Fixture integration check'};
    const {id,taskNumber} = await post('/api/jobs',request);
    assert.equal((await post('/api/jobs',request)).taskNumber,taskNumber);
    const listResponse=await fetch(base+'/api/jobs',{headers});
    assert.equal(listResponse.status,200);
    assert.ok((await listResponse.json()).some(job=>job.id===id && job.taskNumber===taskNumber));
    let job;
    let steered=false;
    while (Date.now() < deadline) {
      if (exited) throw Error(`Worker exited unexpectedly: ${JSON.stringify(exited)} ${output}`);
      job = (await pool.query('SELECT status FROM operations.jobs WHERE id = $1', [id])).rows[0];
      if (job.status === 'running' && !steered) {
        await post('/api/jobs/'+id+'/instructions',{requestId:randomUUID(),message:'Check the same workspace'});
        steered=true;
      }
      if (job.status === 'completed' && notifications >= 2 && refreshes>=6) break;
      if (job.status === 'failed') throw Error('Fixture job failed');
      await delay(100);
    }
    assert.equal(job?.status, 'completed', 'fixture job completes');
    assert.ok(notifications >= 2, 'worker sends claim and completion notifications');
    assert.ok(refreshes>=6,'socket receives job creation, pickup, steering and completion');
    const events=await (await fetch(base+'/api/jobs/'+id+'/events',{headers})).json();
    assert.deepEqual(events.map(row=>row.kind),['queued','running','instruction','completed']);
    assert.equal(events[3].detail,'Follow-up verified in same workspace');
    assert.equal(events[3].evidence.provider,'fixture');
    const pending=await Promise.all(Array.from({length:6},()=>post('/api/jobs',{requestId:randomUUID(),goal:'Drop database test'})));
    assert.ok(pending.every(job=>job.status==='waiting'));
    const approvalResponse=await fetch(base+'/api/approvals',{headers});
    assert.equal(approvalResponse.status,200);
    const approvals=await approvalResponse.json();
    assert.ok(pending.every(job=>approvals.some(item=>item.jobId===job.id))); 
    assert.equal(new Set([taskNumber,...pending.map(job=>job.taskNumber)]).size,7);
    // Exercise retained patch/check evidence through the real node-postgres history path.
    const retainedJob = pending[0];
    const leaseId = randomUUID();
    await pool.query("UPDATE operations.jobs SET status='running', lease_id=$2, lease_expires_at=now()+interval '1 minute' WHERE id=$1", [retainedJob.id, leaseId]);
    const retainedEvidence = { provider:'codex', elapsedMs:1234, checks:['npm test'], changes:'retained', outcome:'completed' };
    assert.equal(await new JobStore(pool).finish(retainedJob.id, leaseId, 'completed', 'Patch saved', retainedEvidence), true);
    const retainedResponse = await fetch(base+'/api/jobs/'+retainedJob.id+'/events',{headers});
    assert.equal(retainedResponse.status, 200);
    const retainedEvents = await retainedResponse.json();
    assert.equal(retainedEvents.at(-1).detail, 'Patch saved');
    assert.deepEqual(retainedEvents.at(-1).evidence, retainedEvidence);
    const migrations = await pool.query('SELECT count(*)::integer AS count FROM operations.migrations');
    assert.ok(migrations.rows[0].count > 0);
    console.log('PASS: PostgreSQL migrations, standalone fixture worker, events and notifications');
  } finally {
    if (!exited) {
      const stopped = new Promise(resolve => worker.once('exit', resolve));
      if (process.platform==='win32') worker.disconnect();
      else worker.kill('SIGTERM');
      const timeout = setTimeout(() => worker.kill('SIGKILL'), 10000);
      await stopped;
      clearTimeout(timeout);
    }
    socket?.disconnect();
    await listener.close();
    if (io) await io.close();
    if (app) await app.close();
    await pool.end();
  }
  assert.equal(exited?.code, 0, `worker shutdown failed: ${output}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });



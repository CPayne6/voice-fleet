// Exercise the production host runner against installed CLIs on a disposable internal network.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {chmodSync,mkdtempSync,rmSync,writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join,resolve} = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {openSession} = require('../../apps/runner/dist');
const docker = (...args) => execFileSync('docker',args,{encoding:'utf8',timeout:30000}).trim();

async function check(provider,image,bundle) {
  const network = 'fleet-check-'+randomUUID();
  const gateway = network+'-gateway';
  docker('network','create','--internal',network);
  let started = false;
  try {
    const mounts = ['apps/runner/dist','infra/check-worker','infra/gateway/server.js']
      .flatMap(path=>['-v',resolve(path)+':/test/'+path+':ro']);
    // worker.js imports the SDK even for scripted fixtures. Mount only its runtime entry points.
    for(const file of ['package.json','index.cjs']) {
      mounts.push('-v',resolve('packages/agent-sdk',file)+':/test/node_modules/@fleet/agent-sdk/'+file+':ro');
    }
    docker('run','-d','--name',gateway,'--network',network,'--network-alias','fleet-gateway',
      '--cap-drop','ALL','--security-opt','no-new-privileges',...mounts,image,
      'node','/test/infra/check-worker/clients.cjs','--fixture-gateway',provider);
    started = true;
    for(let i=0;!docker('logs',gateway).includes('Fixture gateway ready');i++) {
      if(i>=40) throw Error('Fixture gateway startup timed out');
      await delay(250);
    }
    process.env.FLEET_WORKER_NETWORK=network;
    const checkCommand=['node','-e',
      "if(require('fs').readFileSync('fixture.txt','utf8').trim()!=='corrected')process.exit(1)"];
    const session=await openSession(provider,AbortSignal.timeout(240000),bundle,{image,check:checkCommand});
    try {
      const first=JSON.parse(await session.turn('first-turn-283: Write original to fixture.txt'));
      assert.equal(first.check,'failed');
      assert.match(first.patch,/^\+original$/m);
      const next=JSON.parse(await session.turn('second-turn-849: Change fixture.txt to corrected'));
      assert.equal(next.result,'correction received');
      assert.equal(next.check,'passed');
      assert.match(next.patch,/^\+corrected$/m);
    } finally { await session.close(); }
    assert.equal(docker('ps','-a','--filter','network='+network,'--format','{{.Names}}'),gateway);
    console.log(provider+' container returned a corrected patch and passed the repository check');
  } catch (error) {
    if (started) {
      const labels = docker('logs', gateway).split('\n').filter(line => /^FIXTURE_TOOL_DIAGNOSTIC: (?:[a-z,-]+|unclassified)$/.test(line));
      for (const line of labels) console.error(line);
    }
    throw error;
  } finally {
    if(started) docker('rm','-f',gateway);
    docker('network','rm',network);
  }
}
async function main(){
  const image=docker('image','inspect','fleet-worker:ci','--format','{{.Id}}');
  const root=mkdtempSync(join(tmpdir(),'fleet-docker-'));
  try {
    const git=(...args)=>execFileSync('git',args,{cwd:root});
    git('init','-q','-b','main');
    writeFileSync(join(root,'README.md'),'Fixture repository\n');
    git('add','README.md');
    git('-c','user.name=Fixture','-c','user.email=test@example.test','commit','-qm','initial');
    const bundle=join(root,'source.bundle');
    git('bundle','create',bundle,'HEAD','--branches');
    chmodSync(bundle,0o644);
    for(const provider of ['claude','codex']) await check(provider,image,bundle);
  } finally {rmSync(root,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

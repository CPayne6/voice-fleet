const {test} = require('node:test');
const assert = require('node:assert/strict');
const {settings} = require('./runner.cjs');
const pass = 'x'.repeat(64);
const image = 'sha256:'+'b'.repeat(64);
const args = ['codex','/srv/git/app.git','main',image,'fleet-private','/run/user/1001/docker.sock'];
const inspect = (host,type,name) => {
  assert.equal(host,'unix:///run/user/1001/docker.sock');
  return type === 'image' ? {Id:name} : type === 'gateway' ? {healthy:true,providers:['codex','claude']} : {Name:name,Internal:true};
};
test('both providers use the inspected daemon and the loopback database', () => {
  for (const provider of ['claude','codex']) {
    const lines = settings(pass,[provider,...args.slice(1)],inspect);
    assert.ok(lines.includes('FLEET_WORKER_MODE='+provider));
    assert.ok(lines.includes('DOCKER_HOST=unix:///run/user/1001/docker.sock'));
    assert.ok(lines.includes('PGPORT=55432'));
  }
});
test('rejects unsafe or unavailable worker settings', () => {
  for (const [i,value] of ['other','/repo\nPGHOST=x','../bad','latest','host','/var/run/docker.sock'].entries()) {
    assert.throws(()=>settings(pass,args.with(i,value),inspect));
  }
  assert.throws(()=>settings(pass,args,()=>null), /Image/);
  assert.throws(()=>settings(pass,args,()=>({Id:image,Name:args[4],Internal:false})), /internal/);
  assert.throws(()=>settings(undefined,['fixture']));
  assert.ok(!settings(pass,['fixture']).some(line=>line.startsWith('DOCKER_HOST')));
});

test('private project settings survive generation with inspected image overrides', () => {
  const other='sha256:'+'a'.repeat(64);
  const project={remote:'/srv/git/atlas.git',base:'develop',image:other,check:['npm','test']};
  const config=p=>({FLEET_REPOSITORIES_JSON:JSON.stringify({atlas:p}),FLEET_CHECK_JSON:'["node","--test"]'});
  const seen=[];
  const lines=settings(pass,args,(...input)=>{seen.push(input[2]);return inspect(...input)},config(project));
  assert.ok(seen.includes(other));
  for(const [key,value] of Object.entries(config(project))) assert.ok(lines.includes(key+"='"+value+"'"));
  for(const bad of [{image:'latest'},{base:'../x'},{check:[]},{remote:'file:///tmp/x'}])
    assert.throws(()=>settings(pass,args,inspect,config({...project,...bad})));
});

test('rejects unmatched voice routes and preserves apostrophes in a systemd field',()=>{
  const config={FLEET_PROJECTS:'atlas,shop',FLEET_REPOSITORIES_JSON:JSON.stringify({atlas:{remote:'/srv/atlas'}})};
  assert.throws(()=>settings(pass,args,inspect,config),/missing/);
  const check=['node','-e',"console.log('hello')"];
  const line=settings(pass,args,inspect,{FLEET_CHECK_JSON:JSON.stringify(check)}).find(s=>s.startsWith('FLEET_CHECK_JSON='));
  assert.equal(line.split("'").length,3);
  assert.deepEqual(JSON.parse(line.split("'")[1]),check);
});

test('requires a healthy gateway with the selected provider',()=>{
  for (const gateway of [null,{healthy:false,providers:['codex']},{healthy:true,providers:['claude']}])
    assert.throws(()=>settings(pass,args,(host,type,name)=>type === 'gateway' ? gateway : inspect(host,type,name)),/healthy fleet-gateway/);
});

test('parses Docker inspection output and rejects ambiguous gateways',()=>{
  const {discoverGateway}=require('./runner.cjs');
  const runFor = outputs => (_cmd, args) => {
    if (args.includes('network')) return JSON.stringify([{Containers:Object.fromEntries(Object.keys(outputs).map(id=>[id,{}]))}]);
    assert.ok(args.includes('--type')); assert.equal(args[args.indexOf('--type')+1],'container');
    return outputs[args.at(-1)];
  };
  const idle='null ["idle"]';
  const both='"healthy" ["fleet-gateway","gateway"] REQUIRE_OPENAI=1\nREQUIRE_ANTHROPIC=1';
  assert.deepEqual(discoverGateway('host','net',runFor({idle, gateway:both})), {healthy:true,providers:['codex','claude']});
  assert.deepEqual(discoverGateway('host','net',runFor({gateway:'"unhealthy" ["fleet-gateway"] REQUIRE_OPENAI=1'})), {healthy:false,providers:['codex']});
  assert.deepEqual(discoverGateway('host','net',runFor({gateway:'null ["fleet-gateway"] REQUIRE_ANTHROPIC=1'})), {healthy:false,providers:['claude']});
  assert.throws(()=>discoverGateway('host','net',runFor({a:both,b:both})),/Ambiguous/);
});

test('ignores a container removed during inspection',()=>{
  const {discoverGateway}=require('./runner.cjs'); let networkCalls=0;
  const run=(_cmd,args)=>{
    if(args.includes('network')) return JSON.stringify([{Containers:++networkCalls===1?{gone:{},gateway:{}}:{gateway:{}}}]);
    if(args.at(-1)==='gone') throw Error('removed');
    return '"healthy" ["fleet-gateway"] REQUIRE_OPENAI=1';
  };
  assert.deepEqual(discoverGateway('host','net',run),{healthy:true,providers:['codex']});
});

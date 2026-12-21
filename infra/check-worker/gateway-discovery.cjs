'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { discoverGateway } = require('../host/runner.cjs');
const network = 'fleet-preflight-' + randomUUID().slice(0,8);
const host = 'unix:///var/run/docker.sock';
const docker = (...args) => execFileSync('docker', args, {stdio:['ignore','pipe','inherit']}).toString().trim();
const containers = [];
(async () => {
  try {
    docker('network','create','--internal',network);
    containers.push(docker('run','-d','--network',network,'fleet-worker:ci','sleep','120'));
    containers.push(docker('run','-d','--network',network,'--network-alias','fleet-gateway','-e','REQUIRE_OPENAI=1','-e','REQUIRE_ANTHROPIC=1','--health-cmd','true','--health-interval','1s','--health-retries','2','fleet-worker:ci','sleep','120'));
    let gateway;
    for (let attempt=0; attempt<30; attempt++) {
      gateway=discoverGateway(host,network);
      if (gateway?.healthy) break;
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    assert.deepEqual(gateway,{healthy:true,providers:['codex','claude']});
    containers.push(docker('run','-d','--network',network,'--network-alias','fleet-gateway','fleet-worker:ci','sleep','120'));
    assert.throws(()=>discoverGateway(host,network),/Ambiguous/);
    console.log('PASS: Docker gateway discovery and ambiguity');
  } finally {
    for (const id of containers) { try { docker('rm','-f',id); } catch {} }
    try { docker('network','rm',network); } catch {}
  }
})().catch(error=>{console.error(error.message);process.exitCode=1});

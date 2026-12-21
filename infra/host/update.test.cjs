const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');

test('registry updater defers busy jobs, pairs versions and restores the old release on failure',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-update-'));
  try {
    const bin=path.join(root,'bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(root,'infra/host'),{recursive:true});
    fs.copyFileSync(path.join(__dirname,'update.sh'),path.join(root,'infra/host/update.sh'));
    fs.writeFileSync(path.join(root,'infra/host/preflight.cjs'),'');
    fs.writeFileSync(path.join(root,'infra/host/voice-ready.cjs'),'');
    fs.writeFileSync(path.join(root,'.env'),'FLEET_IMAGE=ghcr.io/owner/fleet\nFLEET_TAG=main\n');
    fs.mkdirSync(path.join(root,'runner'));
    fs.symlinkSync('runner',path.join(root,'active-runner'));
    const stub=(name,body)=>fs.writeFileSync(path.join(bin,name),'#!/bin/bash\nset -eu\n'+body,{mode:0o755});
    stub('systemctl',`echo "$*" >> service.log
if [[ $1 == show ]]; then echo /opt/voice-fleet/active-runner/dist/worker-main.js; fi`);
    stub('sleep','exit 0');
    stub('curl','exit 0');
    stub('docker',`case "$1" in
pull|tag|rm) ;;
image) echo "sha256:$NEW" ;;
inspect) echo "sha256:$OLD" ;;
create) echo fixture ;;
cp) mkdir -p "$3/dist" "$3/node_modules/@fleet/runner/dist"
    echo stub > "$3/dist/worker-main.js"
    echo stub > "$3/node_modules/@fleet/runner/dist/process.js" ;;
compose)
  case "$*" in
  *" ps "*) echo control ;;
  *" exec -T control node "*) if [[ "$FAIL" == voice && "$(tail -n 1 revisions.log)" == "$NEW" ]]; then exit 1; fi ;;
  *" exec "*) echo "$BUSY" ;;
  *" up "*) echo "$FLEET_TAG" >> revisions.log
    if [[ "$FAIL" == yes && "$FLEET_TAG" == "$NEW" ]]; then exit 1; fi ;;
  *) exit 2 ;;
  esac ;;
*) exit 2 ;;
esac`);
    const OLD='a'.repeat(64),NEW='b'.repeat(64);
    const run=(BUSY,FAIL)=>spawnSync('bash',['infra/host/update.sh'],{
      cwd:root,encoding:'utf8',env:{PATH:bin+':'+process.env.PATH,OLD,NEW,BUSY,FAIL},timeout:10000
    });
    const link=()=>fs.readlinkSync(path.join(root,'active-runner'));
    assert.match(run('1','no').stdout,/deferred/);
    assert.equal(link(),'runner');
    assert.equal(run('0','yes').status,1);
    assert.equal(link(),'runner');
    assert.equal(run('0','voice').status,1);
    assert.equal(link(),'runner');
    const success=run('0','no');
    assert.equal(success.status,0,success.stderr);
    assert.equal(link(),'runner-'+NEW);
    assert.deepEqual(fs.readFileSync(path.join(root,'revisions.log'),'utf8').trim().split('\n'),[NEW,OLD,NEW,OLD,NEW]);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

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
    for (const file of ['update.sh','compose.cjs']) {
      fs.copyFileSync(path.join(__dirname,file),path.join(root,'infra/host',file));
    }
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
    stub('docker',`source ./fixture-state
case "$1" in
pull|tag|rm) ;;
image) echo "sha256:$NEW" ;;
inspect) echo "sha256:$OLD" ;;
create) echo fixture ;;
cp) mkdir -p "$3/dist" "$3/node_modules/@fleet/runner/dist"
    echo stub > "$3/dist/worker-main.js"
    echo stub > "$3/node_modules/@fleet/runner/dist/process.js" ;;
compose)
  [[ $2 == --env-file && $3 == "$PWD/.env" && $COMPOSE_PROJECT_NAME == fleet-fixture ]]
  [[ ! -v COMPOSE_PROFILES && ! -v COMPOSE_ENV_FILES && ! -v CF_ACCESS_OWNER && ! -v LIVEKIT_URL && ! -v WHISPER_MODEL_DIR ]]
  case "$*" in
  *" ps "*) echo control ;;
  *" exec -T control node "*) if [[ "$FAIL" == voice && "$(tail -n 1 revisions.log)" == "$NEW" ]]; then exit 1; fi ;;
  *" exec "*) echo "$BUSY" ;;
  *" up "*) [[ $FLEET_IMAGE == voice-fleet-release && "$*" == *" --no-deps "* ]]
    if [[ "$SPEECH" == yes ]]; then [[ "$*" == *" -f compose.kokoro.yaml "* && "$*" == *" --no-build "* && "$*" == *" control whisper kokoro" ]]; else [[ "$*" == *" control whisper" ]]; fi
    echo "$FLEET_TAG" >> revisions.log
    if [[ "$FAIL" == yes && "$FLEET_TAG" == "$NEW" ]]; then exit 1; fi ;;
  *) exit 2 ;;
  esac ;;
*) exit 2 ;;
esac`);
    const OLD='a'.repeat(64),NEW='b'.repeat(64);
    const run=(BUSY,FAIL,SPEECH='no')=>{
      fs.writeFileSync(path.join(root,'.env'), 'FLEET_IMAGE=ghcr.io/owner/fleet\nFLEET_TAG=main\n'+(SPEECH === 'yes' ? 'FLEET_KOKORO_ENABLED=1\nFLEET_KOKORO_MODEL_DIR=/fixture\n' : ''));
      fs.writeFileSync(path.join(root,'fixture-state'), `OLD=${OLD}\nNEW=${NEW}\nBUSY=${BUSY}\nFAIL=${FAIL}\nSPEECH=${SPEECH}\n`);
      return spawnSync('bash',['infra/host/update.sh'],{
        cwd:root,encoding:'utf8',env:{
          PATH:bin+':'+process.env.PATH,
          COMPOSE_PROJECT_NAME:'fleet-fixture',COMPOSE_PROFILES:'*',COMPOSE_ENV_FILES:'wrong.env',
          CF_ACCESS_OWNER:'different@example.invalid',LIVEKIT_URL:'wss://different.invalid',
          WHISPER_MODEL_DIR:'/tmp/wrong',FLEET_IMAGE:'wrong',FLEET_TAG:'wrong',
        },timeout:10000
      });
    };
    const link=()=>fs.readlinkSync(path.join(root,'active-runner'));
    assert.match(run('1','no').stdout,/deferred/);
    assert.equal(link(),'runner');
    assert.equal(run('0','yes').status,1);
    assert.equal(link(),'runner');
    assert.equal(run('0','voice').status,1);
    assert.equal(link(),'runner');
    assert.equal(run('0','yes','yes').status,1);
    assert.equal(link(),'runner');
    const success=run('0','no','yes');
    assert.equal(success.status,0,success.stderr);
    assert.equal(link(),'runner-'+NEW);
    assert.deepEqual(fs.readFileSync(path.join(root,'revisions.log'),'utf8').trim().split('\n'),[NEW,OLD,NEW,OLD,NEW,OLD,NEW]);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

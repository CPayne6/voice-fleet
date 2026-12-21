const {execFileSync} = require('node:child_process');
const {mkdtempSync,rmSync,writeFileSync} = require('node:fs');
const {randomBytes}=require('node:crypto');
const {resolve,join}=require('node:path');
const {Client}=require('../../apps/control/node_modules/pg');

async function run(){
  const bin=resolve('artifacts/pg-check/bin');
  const dir=mkdtempSync(resolve('artifacts/pg-check/cluster-'));
  const data=join(dir,'data');
  const env={...process.env,PGHOST:'127.0.0.1',PGPORT:'25437',PGUSER:'postgres',
    PGPASSWORD:randomBytes(32).toString('hex'),PGDATABASE:'fleet_ci'};
  const ctl=(...args)=>execFileSync(join(bin,'pg_ctl.exe'),['-D',data,'-w',...args],{env,windowsHide:true,stdio:'inherit'});
  let started=false;
  try{
    const pw=join(dir,'test-password');
    writeFileSync(pw,env.PGPASSWORD+'\n',{mode:0o600,flag:'wx'});
    execFileSync(join(bin,'initdb.exe'),['-D',data,'--no-locale','-E','UTF8','-U','postgres','-A','scram-sha-256','--pwfile='+pw],
      {env,windowsHide:true});
    rmSync(pw);
    ctl('-l',join(dir,'postgres.log'),'-o','-h 127.0.0.1 -p '+env.PGPORT,'start');
    started=true;
    const client=new Client({host:env.PGHOST,port:Number(env.PGPORT),user:env.PGUSER,password:env.PGPASSWORD,database:'postgres'});
    await client.connect();
    try { await client.query('CREATE DATABASE fleet_ci'); } finally { await client.end(); }
    const provider=process.argv[2];
    if(provider && !['claude','codex'].includes(provider)) throw Error('Expected claude or codex');
    const script=provider?['infra/voice-check/run.cjs',provider]:['infra/check-postgres/run.cjs'];
    execFileSync(process.execPath,script,{env,windowsHide:true,stdio:'inherit',timeout:120000});
  } finally {
    if(started) ctl('-m','fast','stop');
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});

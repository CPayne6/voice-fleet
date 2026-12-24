'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync,spawn}=require('node:child_process');
if(process.platform!=='linux')throw Error('This fixture requires Linux');
const root=path.resolve(__dirname,'../..'),work=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-third-party-'));let child,timer;
const clean=()=>{if(timer)clearTimeout(timer);fs.rmSync(work,{recursive:true,force:true});};
try{
 const output=execFileSync('npm',['pack','--ignore-scripts','--pack-destination',work],{cwd:path.join(root,'packages/agent-sdk'),encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 if(!/^[A-Za-z0-9._-]+\.tgz$/.test(output))throw Error('Unexpected package name');
 const app=path.join(work,'external');fs.mkdirSync(app);fs.writeFileSync(path.join(app,'package.json'),'{"private":true}');
 execFileSync('npm',['install','--offline','--ignore-scripts','--no-audit','--no-fund',path.join(work,output)],{cwd:app,stdio:'ignore'});
 fs.copyFileSync(path.join(__dirname,'plugin.cjs'),path.join(app,'plugin.cjs'));
 child=spawn(process.execPath,[path.join(__dirname,'fixture.cjs')],{stdio:'inherit',detached:true,env:{...process.env,FLEET_TEST_SOURCE:root,FLEET_TEST_APP:app}});
 timer=setTimeout(()=>{try{process.kill(-child.pid,'SIGTERM')}catch{}},90000);timer.unref();
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{try{process.kill(-child.pid,signal)}catch{}});
 child.once('error',error=>{console.error(error.message);clean();process.exitCode=1;});
 child.once('exit',(code,signal)=>{clean();if(code!==0){console.error('Third-party check failed'+(signal?' ('+signal+')':''));process.exitCode=1;}});
}catch(error){clean();throw error;}

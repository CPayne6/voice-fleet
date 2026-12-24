'use strict';
// Opt-in Linux-only acceptance: all identities, providers, TLS keys, and state are disposable.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync,spawn}=require('node:child_process');
if(process.platform!=='linux')throw Error('This fixture requires Linux');
const root=path.resolve(__dirname,'../..');
const work=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-hosted-recovery-accept-'));let child,timer;
const clean=()=>{if(timer)clearTimeout(timer);fs.rmSync(work,{recursive:true,force:true});};
const fail=error=>{console.error(error.message);clean();process.exitCode=1;};
try {
 const source=path.join(root,'packages/fleet-connect'),stage=path.join(work,'stage'),vendor=path.join(stage,'vendor'),bin=path.join(work,'fake-bin');fs.mkdirSync(vendor,{recursive:true});fs.mkdirSync(bin);fs.mkdirSync(path.join(work,'agent-package'));
 for(const name of ['package.json','cli.cjs','enroll.cjs','session.cjs','state.cjs','workspace-edits.cjs','WORKSPACE-EDITS.md'])fs.copyFileSync(path.join(source,name),path.join(stage,name));
 fs.copyFileSync(path.join(root,'packages/agent-sdk/index.cjs'),path.join(vendor,'agent-sdk.cjs'));
 const output=execFileSync('npm',['pack','--ignore-scripts','--pack-destination',work],{cwd:stage,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 if(!/^[A-Za-z0-9._-]+\.tgz$/.test(output))throw Error('Unexpected package filename');
 execFileSync('tar',['xzf',path.join(work,output),'-C',path.join(work,'agent-package')]);
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(work,'key.pem'),'-out',path.join(work,'cert.pem'),'-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
 const fake=String.raw`#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');const p=path.basename(process.argv[1]);process.stdin.resume();process.stdin.on('end',()=>{const id=p==='codex'?'00000000-0000-4000-8000-000000000001':'00000000-0000-4000-8000-000000000002';const before=fs.readFileSync(path.join(process.cwd(),'src/app.js'),'utf8');const match=/value = (\d+)/.exec(before);if(!match)process.exit(2);const after=before.replace(match[0],'value = '+(Number(match[1])+1));const result=JSON.stringify({type:'fleet.workspace-edits.v1',changes:[{path:'src/app.js',before,after}]});fs.appendFileSync(path.join(os.homedir(),'provider-calls.log'),p+'\n');if(p==='codex'){console.log(JSON.stringify({type:'thread.started',thread_id:id}));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:result}}));}else{console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result}));}});
`;
 for(const name of ['claude','codex'])fs.writeFileSync(path.join(bin,name),fake,{mode:0o700});
 // Stop the connector precisely after a replacement is written and before checks finish.
 const gitWrapper = '#!/bin/sh\ncase "$*" in *"diff --check"*) if [ -f "'+work+'/pause-edit" ]; then rm "'+work+'/pause-edit"; touch "'+work+'/edit-paused"; kill -STOP "$PPID"; fi;; esac\nexec /usr/bin/git "$@"\n';
 fs.writeFileSync(path.join(bin,'git'),gitWrapper,{mode:0o700});
 child=spawn(process.execPath,[path.join(__dirname,'fixture.cjs')],{stdio:'inherit',detached:true,env:{...process.env,ACCEPT_SRC:root,ACCEPT_WORK:work,NODE_EXTRA_CA_CERTS:path.join(work,'cert.pem')}});
 timer=setTimeout(()=>{try{process.kill(-child.pid,'SIGTERM')}catch{}},180000);timer.unref();
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{try{process.kill(-child.pid,signal)}catch{}});
 child.once('error',fail);child.once('exit',(code,signal)=>{clean();if(code!==0){console.error('Hosted recovery acceptance failed'+(signal?' ('+signal+')':''));process.exitCode=1;}});
} catch(error){fail(error);}

'use strict';
// Owns only the test Whisper child; closes it when the parent pipe closes or deadline expires.
const {spawn}=require('node:child_process');
const [binary,model,lifetime='180']=process.argv.slice(2);if(!binary||!model||!Number.isInteger(+lifetime)||+lifetime<1||+lifetime>1200)process.exit(2);
const child=spawn(binary,['--host','127.0.0.1','--port','8080','-m',model,'-l','en','-t','4'],{stdio:'ignore',windowsHide:true});
let stopped=false;const stop=()=>{if(stopped)return;stopped=true;clearTimeout(timer);if(child.exitCode===null)child.kill();};
child.once('error',()=>{process.exitCode=1;stop();process.stdin.destroy();});
child.once('close',()=>{clearTimeout(timer);process.stdin.destroy();});
const timer=setTimeout(stop,1000*Number(lifetime));timer.unref();
process.stdin.resume();process.stdin.once('end',stop);process.stdin.once('error',stop);
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,stop);

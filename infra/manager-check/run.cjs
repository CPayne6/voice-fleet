'use strict';
// One disposable, local-only rehearsal. No phone, microphone, provider, browser or playback.
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { startServices } = require('../hosted-spoken-edit-check/run.cjs');
const { createSpeechService, validSpeechWav } = require('../../apps/control/dist/speech');
const { transcribe } = require('../../apps/voice/dist/audio');
const root = path.resolve(__dirname,'../..');
const speech = createSpeechService(true);
const expected = ['Fleet, ask Atlas and Beacon to check their tests.', 'Fleet, ask Atlas to check the login form.'];
let stage = 'configuration';

async function recognize(text, synthesize=message=>speech('fixture',{text:message})) {
  const wav = await synthesize(text);
  // The pinned Kokoro writes canonical mono PCM16 at 24 kHz. Whisper expects 16 kHz.
  if (!validSpeechWav(wav) || wav.toString('ascii',36,40) !== 'data') throw Error('Unexpected WAV');
  const samples = new Int16Array(Math.floor((wav.length-44)/3)+9600);
  const at = i => wav.readInt16LE(44+2*i);
  for (let out=0; out<samples.length-9600; out++) {
    const pos=out*1.5;
    samples[out+4800]=Number.isInteger(pos)?at(pos):(at(Math.floor(pos))+at(Math.ceil(pos)))/2;
  }
  return transcribe(samples,(url,init)=>fetch(url,{...init,redirect:'error'}),20000);
}

async function main() {
  if (process.platform !== 'win32') throw Error('Use the Windows launcher');
  const node = process.env.FLEET_SPOKEN_LINUX_NODE;
  if (!node?.startsWith('/') || /[\x00-\x1f]/.test(node)) throw Error('WSL Node required');
  const linuxRoot = execFileSync('wsl.exe',['--exec','wslpath','-u',root],{encoding:'utf8',windowsHide:true}).trim();
  if (!linuxRoot.startsWith('/') || /[\x00-\x1f]/.test(linuxRoot)) throw Error('Linux checkout required');
  process.env.FLEET_SPOKEN_KOKORO='1';
  stage = 'verified Whisper and Kokoro startup';
  const stop=await startServices(linuxRoot);
  try {
    console.log('PASS loopback Whisper and Kokoro ready.');
    const inputs=[];
    for (const text of expected) {
      stage='synthetic request '+(inputs.length+1);
      const transcript=await recognize(text);
      const words=value=>value.toLowerCase().replace(/[^a-z0-9 ]/g,'').trim().replace(/ +/g,' ');
      if (words(text)!==words(transcript)) throw Error('Recognition mismatch');
      inputs.push(transcript);
    }
    console.log('PASS two generated voice requests matched through Whisper.');
    stage='signed-in manager routing and return speech';
    const child=spawn('wsl.exe',['--exec','/usr/bin/timeout','120s','/usr/bin/env','-i',
      'PATH=/usr/bin:/bin','FLEET_MANAGER_SYNTHETIC_AUDIO=1',node,linuxRoot+'/apps/control/dist/manager-delegation-flow.test.js'],
      {stdio:['pipe','pipe','ignore'],windowsHide:true});
    const done=once(child,'close');
    let output='';
    child.stdout.on('data',chunk=>{output=(output+chunk.toString()).slice(-6000);});
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(inputs));
    const [code]=await done;
    if(code!==0 || !output.includes('# pass 1') || !output.includes('# fail 0')) throw Error('Local manager check failed');
    console.log('PASS signed fixture owner, two manager turns, two approved targets, one targeted correction and two authenticated response WAVs.');
  } finally { await stop(); }
}
if (require.main === module) main().catch(error=>{
  const detail=['EADDRINUSE','EACCES','ENOENT'].includes(error.code)?' ('+error.code+')':'';
  console.error('Manager rehearsal failed at '+stage+detail+'. No automatic retry.');
  process.exitCode=1;
});
module.exports={recognize};

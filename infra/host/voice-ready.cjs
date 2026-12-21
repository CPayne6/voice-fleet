'use strict';
// Executed inside control, which shares Whisper's network namespace.
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function probe() {
  const wav = Buffer.alloc(44 + 32000);
  wav.write('RIFF',0); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(16000,24); wav.writeUInt32LE(32000,28); wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(32000,40);
  const form = new FormData(); form.append('file',new Blob([wav],{type:'audio/wav'}),'silence.wav'); form.append('response_format','json');
  const [livekit, whisper] = await Promise.all([
    fetch('http://livekit:7880/',{signal:AbortSignal.timeout(5000)}),
    fetch('http://127.0.0.1:8080/inference',{method:'POST',body:form,signal:AbortSignal.timeout(5000)})
  ]);
  if (!livekit.ok || !whisper.ok) throw Error('Voice service not ready');
  const result = await whisper.json();
  if (typeof result.text !== 'string' || result.text.length > 2200) throw Error('Invalid transcription');
}
(async()=>{ for(let attempt=0;attempt<6;attempt++){try{await probe();console.log('Voice services ready');return;}catch{if(attempt<5)await delay(2000);}} throw Error('Voice services did not become ready'); })().catch(error=>{console.error(error.message);process.exitCode=1});

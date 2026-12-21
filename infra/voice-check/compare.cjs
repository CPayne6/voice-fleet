// Local inference only. Feed identical generated 16 kHz PCM to both recognizers.
const {resolve,join}=require('node:path');
const {readFileSync,writeFileSync}=require('node:fs');
const {spawn}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const {WakeGate,parseCommand}=require('../../packages/fleet/dist');
const {transcribe}=require('../../apps/voice/dist/audio');
const root=resolve('artifacts/asr');
const echo=process.argv.includes('--echo');
const samples=resolve('artifacts/rtc-check');
const model=join(root,'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17');
const {OnlineRecognizer}=require(join(root,'node_modules/sherpa-onnx-node'));
const precision=process.argv.includes('--fp32')?'fp32':'int8';
const part=name=>join(model,name+'-epoch-99-avg-1'+(precision==='int8'?'.int8':'')+'.onnx');
const online=new OnlineRecognizer({
  featConfig:{sampleRate:16000,featureDim:80},
  modelConfig:{transducer:{encoder:part('encoder'),decoder:part('decoder'),joiner:part('joiner')},
    tokens:join(model,'tokens.txt'),numThreads:2,provider:'cpu',debug:0},
  decodingMethod:'greedy_search',enableEndpoint:false
});
const cases={
  status:'check status',interrupt:'stop speaking',queue:'queue a job to fix the login form',
  parallel:'queue a job to review the color scheme',named:'queue project atlas to review the color scheme',
  steer:'tell task one check the second case'
};
function audio(name,noisy){
  const pcm=readFileSync(join(samples,(echo?'echo-':'')+name+'.pcm'));
  let end=pcm.length;
  while(end>0 && Math.abs(pcm.readInt16LE(end-2))<200) end-=2;
  // Match the production segmenter's 200 ms pre-roll.
  const signal=new Int16Array(3200+end/2);
  signal.set(new Int16Array(pcm.buffer,pcm.byteOffset,end/2),3200);
  if(!noisy) return signal;
  let seed=42;
  const rms=Math.sqrt(signal.reduce((total,s)=>total+s*s,0)/signal.length);
  return signal.map(s=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const noise=(seed/2147483648-1)*Math.sqrt(3)*rms/Math.sqrt(10);
    return Math.round(Math.max(-32768,Math.min(32767,s+noise)));
  });
}
function stream(signal){
  const channel=online.createStream();
  const decode=samples=>{
    channel.acceptWaveform({sampleRate:16000,samples});
    while(online.isReady(channel)) online.decode(channel);
  };
  for(let i=0;i<signal.length;i+=320) decode(Float32Array.from(signal.subarray(i,i+320),s=>s/32768));
  const finish=performance.now();
  decode(new Float32Array(12800));
  channel.inputFinished();
  while(online.isReady(channel)) online.decode(channel);
  return {text:online.getResult(channel).text,tail:performance.now()-finish};
}
function score(text,expected){
  const command=new WakeGate().receive(text,echo?'Echo Fleet':'Fleet');
  if(!command) return 'missed';
  const actual=parseCommand(command.toLowerCase().replace(/[.?!]+$/,''));
  if(actual.kind==='unknown') return 'missed';
  return JSON.stringify(actual)===JSON.stringify(parseCommand(expected))?'correct':'incorrect';
}
async function compare(){
  const child=spawn(process.env.WHISPER_SERVER || join(samples,'Release/whisper-server.exe'),
    ['--host','127.0.0.1','--port','8080','-m',join(samples,'ggml-base.en.bin'),'-l','en','-t','6'],
    {windowsHide:true,stdio:'ignore'});
  let failure;
  child.once('error',error=>{failure=error;});
  try {
    let ready=false;
    for(let i=0;i<100;i++){
      await sleep(100);
      if(failure || child.exitCode!==null) throw failure || Error('Whisper did not start');
      try {const r=await fetch('http://127.0.0.1:8080/',{signal:AbortSignal.timeout(300)});await r.body?.cancel();ready=true;break;} catch {}
    }
    if(!ready) throw Error('Whisper startup timeout');
    await transcribe(audio('status',false));stream(audio('status',false));
    const rows=[];
    for(const noisy of [false,true]) for(const [name,expected] of Object.entries(cases)){
      const signal=audio(name,noisy);
      for(const engine of ['whisper','sherpa']){
        const start=performance.now();
        const result=engine==='whisper'?{text:await transcribe(signal)}:stream(signal);
        const ms=performance.now()-start;
        rows.push({name,engine,noisy,score:score(result.text,expected),ms:Math.round(ms),finalizeMs:Math.round(result.tail??ms),text:result.text.trim()});
      }
    }
    writeFileSync(join(root,'results-'+precision+(echo?'-echo':'')+'.json'),JSON.stringify(rows,null,2));
    for(const engine of ['whisper','sherpa']) for(const noisy of [false,true]){
      const group=rows.filter(r=>r.engine===engine && r.noisy===noisy);
      const times=group.map(r=>r.ms).sort((a,b)=>a-b);
      const count=score=>group.filter(r=>r.score===score).length;
      console.log(engine,noisy?'10dB':'clean',count('correct'),'correct',count('missed'),'missed',count('incorrect'),'incorrect, median compute ms',(times[2]+times[3])/2);
    }
  } finally {if(child.exitCode===null)child.kill();}
}
compare().catch(error=>{console.error(error);process.exitCode=1;});

import type {Request,Response} from 'express';

const MAX_WAV=1_572_864;
const ENGINE='http://127.0.0.1:8880/synthesize';
class SpeechError extends Error { constructor(readonly status:number){super('Speech unavailable');} }

/** Validate the complete bounded PCM WAV before it leaves the server. */
export function validSpeechWav(bytes:Buffer):boolean {
 if(bytes.length<44 || bytes.length>MAX_WAV || bytes.toString('ascii',0,4)!=='RIFF' || bytes.toString('ascii',8,12)!=='WAVE' || bytes.readUInt32LE(4)!==bytes.length-8)return false;
 let offset=12,format=false,data=false;
 while(offset+8<=bytes.length){
  const name=bytes.toString('ascii',offset,offset+4),length=bytes.readUInt32LE(offset+4),start=offset+8,end=start+length;
  if(end>bytes.length)return false;
  if(name==='fmt '){if(format||length<16||bytes.readUInt16LE(start)!==1||bytes.readUInt16LE(start+2)!==1||bytes.readUInt32LE(start+4)!==24000||bytes.readUInt32LE(start+8)!==48000||bytes.readUInt16LE(start+12)!==2||bytes.readUInt16LE(start+14)!==16)return false;format=true;}
  if(name==='data'){if(data||length===0||length%2)return false;data=true;}
  offset=end+(length%2);
 }
 return format&&data&&offset===bytes.length;
}
function textInput(body:unknown):string {
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).join(',')!=='text')throw new SpeechError(400);
 const text=(body as {text?:unknown}).text;
 if(typeof text!=='string'||!text.trim()||Array.from(text).length>500||Buffer.byteLength(text,'utf8')>2000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text))throw new SpeechError(400);
 return text;
}
export function createSpeechService(enabled:boolean,fetcher:typeof fetch=fetch){
 const limits=new Map<string,{start:number;count:number}>();let active=0;
 return async(actor:string,body:unknown,signal?:AbortSignal):Promise<Buffer>=>{
  if(!enabled)throw new SpeechError(503);
  const text=textInput(body);if(!actor||actor.length>1024)throw new SpeechError(401);
  const now=Date.now();for(const [key,value] of limits)if(value.start+60000<=now)limits.delete(key);
  let rate=limits.get(actor);if(!rate){if(limits.size>=1000)throw new SpeechError(429);rate={start:now,count:0};limits.set(actor,rate);}
  if(rate.count>=20||active>=3)throw new SpeechError(429);rate.count++;active++;
  try{
   const abort=signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000);
   const response=await fetcher(ENGINE,{method:'POST',headers:{'content-type':'application/json','accept':'audio/wav'},body:JSON.stringify({text}),signal:abort,redirect:'error'});
   if(!response.ok || !(response.headers.get('content-type')??'').toLowerCase().startsWith('audio/wav'))throw new SpeechError(503);
   const length=response.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_WAV))throw new SpeechError(503);
   const reader=response.body?.getReader();if(!reader)throw new SpeechError(503);const chunks:Uint8Array[]=[];let size=0;
   try{for(;;){const item=await reader.read();if(item.done)break;size+=item.value.length;if(size>MAX_WAV)throw new SpeechError(503);chunks.push(item.value);}}finally{await reader.cancel().catch(()=>{});}
   abort.throwIfAborted();const result=Buffer.concat(chunks,size);if(!validSpeechWav(result))throw new SpeechError(503);return result;
  }catch(error){if(error instanceof SpeechError)throw error;throw new SpeechError(503);}finally{active--;}
 };
}
export type SpeechService=ReturnType<typeof createSpeechService>;
export async function sendSpeech(req:Request,res:Response,actor:string,service:SpeechService):Promise<void>{
 const abort=new AbortController();const closed=()=>{if(!res.writableEnded)abort.abort();};res.once('close',closed);
 try{const wav=await service(actor,req.body,abort.signal);if(abort.signal.aborted||res.destroyed)return;res.set({'Content-Type':'audio/wav','Content-Length':String(wav.length),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});res.status(200).send(wav);}
 catch(error){if(!res.destroyed&&!abort.signal.aborted)res.status(error instanceof SpeechError?error.status:503).json({error:'Speech unavailable'});}
 finally{res.off('close',closed);}
}

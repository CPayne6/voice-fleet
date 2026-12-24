import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request as httpRequest,type Server} from 'node:http';
import {createSpeechService,validSpeechWav} from './speech';
import {createHostedHttp} from './hosted-http';
import type {HostedDevices} from './hosted-devices';
import {createApp} from './main';

function wav():Buffer {const b=Buffer.alloc(48);b.write('RIFF');b.writeUInt32LE(40,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(4,40);return b;}
const audio=wav();
function stubFetch():typeof fetch{return async(input,init)=>{assert.equal(String(input),'http://127.0.0.1:8880/synthesize');assert.equal(init?.method,'POST');assert.deepEqual(JSON.parse(String(init?.body)),{text:'Fixture.'});return new Response(new Uint8Array(audio),{headers:{'content-type':'audio/wav'}});};}

test('local speech validates fixed engine, input, bounded WAV and per-owner quotas',async()=>{
 assert.equal(validSpeechWav(audio),true);const invalid=Buffer.from(audio);invalid.writeUInt16LE(2,22);assert.equal(validSpeechWav(invalid),false);
 const service=createSpeechService(true,stubFetch());assert.deepEqual(await service('owner-a',{text:'Fixture.'}),audio);
 for(const body of [{text:''},{text:'x'.repeat(501)},{text:'Fixture.',extra:true},{text:'\u0000'}])await assert.rejects(service('owner-a',body));
 const broken=createSpeechService(true,async()=>new Response(new Uint8Array(invalid),{headers:{'content-type':'audio/wav'}}));await assert.rejects(broken('owner',{text:'Fixture.'}));
 const huge=createSpeechService(true,async()=>new Response(new Uint8Array(1_572_865),{headers:{'content-type':'audio/wav'}}));await assert.rejects(huge('owner',{text:'Fixture.'}));
 for(let i=0;i<19;i++)await service('owner-a',{text:'Fixture.'});await assert.rejects(service('owner-a',{text:'Fixture.'}),{status:429});assert.deepEqual(await service('owner-b',{text:'Fixture.'}),audio);
 await assert.rejects(createSpeechService(false,stubFetch())('owner',{text:'Fixture.'}),{status:503});
});

test('caller abort reaches the fixed speech engine and yields no audio',async()=>{
 let observed=false;const service=createSpeechService(true,async(_input,init)=>new Promise((_resolve,reject)=>{init!.signal!.addEventListener('abort',()=>{observed=true;reject(Error('aborted'));},{once:true});}));
 const controller=new AbortController();const pending=service('owner',{text:'Fixture.'},controller.signal);controller.abort();await assert.rejects(pending);assert.equal(observed,true);
});

test('hosted speech requires verified owner and exact same origin',async()=>{
 const service=createSpeechService(true,stubFetch());const apps=createHostedHttp({} as HostedDevices,async token=>{if(token!=='valid')throw Error();return {issuer:'fixture',subject:'owner'};},'https://owner.example.invalid',undefined,undefined,undefined,undefined,undefined,undefined,undefined,service);
 const server:Server=apps.owner.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 try{const post=(token:string,origin:string)=>fetch(base+'/api/voice/speech',{method:'POST',headers:{'cf-access-jwt-assertion':token,origin,'content-type':'application/json'},body:JSON.stringify({text:'Fixture.'})});
  assert.equal((await post('bad','https://owner.example.invalid')).status,401);assert.equal((await post('valid','https://other.invalid')).status,403);const ok=await post('valid','https://owner.example.invalid');assert.equal(ok.status,200);assert.match(ok.headers.get('content-type')!,/^audio\/wav/);assert.deepEqual(Buffer.from(await ok.arrayBuffer()),audio);
 }finally{await new Promise<void>(r=>server.close(()=>r()));}
});

test('self-host speech requires verified owner and explicit same-origin header',async()=>{
 const old=process.env.CF_ACCESS_TEAM;process.env.CF_ACCESS_TEAM='fixture';const service=createSpeechService(true,stubFetch());let app:Awaited<ReturnType<typeof createApp>>['app']|undefined,io:Awaited<ReturnType<typeof createApp>>['io']|undefined;
 try{({app,io}=await createApp(undefined,async token=>{if(token!=='valid')throw Error();return 'owner';},'disabled',undefined,undefined,undefined,undefined,service));await app.listen(0,'127.0.0.1');const base=await app.getUrl();
  const post=(token:string,origin?:string)=>fetch(base+'/api/voice/speech',{method:'POST',headers:{'cf-access-jwt-assertion':token,'content-type':'application/json',...(origin?{origin}:{})},body:JSON.stringify({text:'Fixture.'})});
  assert.equal((await post('bad',base)).status,401);assert.equal((await post('valid')).status,403);assert.equal((await post('valid','https://other.invalid')).status,403);const ok=await post('valid',base);assert.equal(ok.status,200);assert.deepEqual(Buffer.from(await ok.arrayBuffer()),audio);
 }finally{await io?.close();await app?.close();if(old===undefined)delete process.env.CF_ACCESS_TEAM;else process.env.CF_ACCESS_TEAM=old;}
});

// Simulate the trusted ingress mapping a freshly read browser cookie to a verified assertion.
async function cookieProxy(target:string):Promise<{server:Server;url:string}>{
 const proxy=createServer((req,res)=>{const headers={...req.headers};delete headers['cf-access-jwt-assertion'];if(req.headers.cookie==='access=fresh')headers['cf-access-jwt-assertion']='valid';const upstream=httpRequest(target+(req.url??''),{method:req.method,headers},reply=>{res.writeHead(reply.statusCode??502,reply.headers);reply.pipe(res);});upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(upstream);});
 await new Promise<void>(r=>proxy.listen(0,'127.0.0.1',r));return {server:proxy,url:`http://127.0.0.1:${(proxy.address() as {port:number}).port}`};
}

test('Android-style cookie and Origin requests reach both real owner routes through synthetic ingress',async()=>{
 const service=createSpeechService(true,stubFetch()),old=process.env.CF_ACCESS_TEAM;process.env.CF_ACCESS_TEAM='fixture';let app:Awaited<ReturnType<typeof createApp>>['app']|undefined,io:Awaited<ReturnType<typeof createApp>>['io']|undefined,hosted:Server|undefined;const proxies:Server[]=[];
 try{
  ({app,io}=await createApp(undefined,async token=>{if(token!=='valid')throw Error();return 'owner';},'disabled',undefined,undefined,undefined,undefined,service));await app.listen(0,'127.0.0.1');const self=await cookieProxy(await app.getUrl());proxies.push(self.server);
  const h=createHostedHttp({} as HostedDevices,async token=>{if(token!=='valid')throw Error();return {issuer:'fixture',subject:'owner'};},'https://owner.example.invalid',undefined,undefined,undefined,undefined,undefined,undefined,undefined,service);hosted=h.owner.listen(0,'127.0.0.1');await new Promise<void>(r=>hosted!.once('listening',r));const hproxy=await cookieProxy(`http://127.0.0.1:${(hosted.address() as {port:number}).port}`);proxies.push(hproxy.server);
  for(const [base,origin] of [[self.url,self.url],[hproxy.url,'https://owner.example.invalid']]){const post=(cookie:string,requestOrigin:string)=>fetch(base+'/api/voice/speech',{method:'POST',headers:{cookie,origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify({text:'Fixture.'})});assert.equal((await post('access=stale',origin)).status,401);assert.equal((await post('access=fresh','https://other.invalid')).status,403);const response=await post('access=fresh',origin);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),audio);}
 }finally{for(const proxy of proxies)await new Promise<void>(r=>proxy.close(()=>r()));if(hosted)await new Promise<void>(r=>hosted!.close(()=>r()));await io?.close();await app?.close();if(old===undefined)delete process.env.CF_ACCESS_TEAM;else process.env.CF_ACCESS_TEAM=old;}
});

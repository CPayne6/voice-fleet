import express, { type Application, type Request, type Response, type NextFunction } from 'express';
import { HttpException } from '@nestjs/common';
import { HostedDevices, type HostedOwner, type HostedGrant, type HostedDescriptor } from './hosted-devices';
import { ownerMarker } from './owner-marker';
import { HostedBrokers } from './hosted-broker';
import { HostedEvents } from './hosted-events';
import type { HostedEnvironments } from './hosted-environments';
import { HostedVoices } from './hosted-voice';
import {CopilotService} from './copilot-service';
import {createHostedCopilotRouter} from './copilot-router';
import {HostedInstructions} from './hosted-instructions';
import {mountDelegation} from './hosted-delegation';
import {createSpeechService,sendSpeech,type SpeechService} from './speech';
type Verify=(token:string)=>Promise<HostedOwner>;
function route(action:(req:Request,res:Response)=>Promise<void>) {
  return (req:Request,res:Response,next:NextFunction)=>{ void action(req,res).catch(next); };
}
function exact(body:unknown,keys:string[]):body is Record<string,any> {
  return !!body && typeof body==='object' && !Array.isArray(body) && Object.keys(body).sort().join(',')===keys.sort().join(',');
}
/** Separate ingress applications: only owner routes accept browser assertions. */
export function createHostedHttp(store:HostedDevices,verify:Verify,ownerOrigin:string,brokers?:HostedBrokers,events?:HostedEvents,notify?:(owner:HostedOwner)=>void,voices?:HostedVoices,capability?:{deviceOrigin:string;connectArchive?:{url:string;sha256:string;supportsEdits?:boolean}},ready?:()=>Promise<void>,copilot?:CopilotService,speech:SpeechService=createSpeechService(process.env.FLEET_LOCAL_SPEECH==='1'),environments?:HostedEnvironments):{owner:Application;device:Application} {
  const url=new URL(ownerOrigin); if(url.protocol!=='https:' || url.origin!==ownerOrigin || url.username || url.password) throw Error('Invalid owner origin');
  if(capability) {const deviceUrl=new URL(capability.deviceOrigin);if(deviceUrl.protocol!=='https:' || deviceUrl.origin!==capability.deviceOrigin || deviceUrl.username || deviceUrl.password || deviceUrl.origin===ownerOrigin) throw Error('Invalid device origin');}
  const owner=express(), device=express();
  for (const app of [owner,device]) { app.disable('x-powered-by'); app.use(express.json({limit:'16kb',strict:true})); app.use((_req,res,next)=>{res.setHeader('Cache-Control','private, no-store');next();}); }
  if(ready) for(const app of [owner,device]) app.get('/health',route(async(_req,res)=>{try{await ready();res.json({ready:true});}catch{res.status(503).json({ready:false});}}));
  owner.use((req,res,next)=>{ const token=req.get('Cf-Access-Jwt-Assertion'); if (!token) {res.sendStatus(401);return;} void verify(token).then(value=>{res.locals.owner=value;next();},()=>res.sendStatus(401)); });
  owner.use((req,res,next)=>{if (!['GET','HEAD'].includes(req.method) && (req.get('Origin')!==ownerOrigin || !req.is('application/json'))) {res.sendStatus(403);return;}next();});
  if(copilot)owner.use('/api/copilot',createHostedCopilotRouter(copilot,res=>res.locals.owner));
  owner.get('/api/account',route(async(_req,res)=>{ const value=res.locals.owner as HostedOwner;res.json({authenticated:true,ownerMarker:ownerMarker(value.issuer,value.subject)}); }));
  if(capability) owner.get('/api/capabilities',route(async(_req,res)=>{res.json({hosted:{enabled:true,...capability,...(copilot?{copilot:true}:{}),...(environments?.available(res.locals.owner)?{environments:true}:{})}});}));
  if(environments) {
    owner.get('/api/environments', route(async(_req,res)=>{
      res.json({environments:await environments.list(res.locals.owner)});
    }));
    for(const action of ['approve','revoke'] as const) {
      owner.post('/api/environments/:name/'+action, route(async(req,res)=>{
        await environments.change(res.locals.owner,String(req.params.name),req.body,action);
        notify?.(res.locals.owner);
        res.sendStatus(204);
      }));
    }
    owner.post('/api/environments/:name/provision', route(async(req,res)=>{
      await environments.provision(res.locals.owner,String(req.params.name),req.body);
      res.status(202).json({accepted:true});
    }));
  }
  if(capability) device.get('/.well-known/voice-fleet',(_req,res)=>{res.json({deviceOrigin:capability.deviceOrigin,ownerOrigin});});
  owner.post('/api/voice/speech',route(async(req,res)=>{const value=res.locals.owner as HostedOwner;await sendSpeech(req,res,JSON.stringify([value.issuer,value.subject]),speech);}));
  if(voices) owner.post('/api/voice/token',route(async(req,res)=>{
    const owner=res.locals.owner as HostedOwner;const token=req.get('Cf-Access-Jwt-Assertion')!;
    let exp:number;try {const payload=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));exp=payload.exp*1000;if(!Number.isSafeInteger(exp)||exp<=Date.now())throw Error('expired');}catch {res.sendStatus(401);return;}
    try {res.json({...await voices.room(owner).issue(exp),ownerMarker:ownerMarker(owner.issuer,owner.subject)});} catch {res.sendStatus(503);}
  }));
  owner.post('/api/devices/preview',route(async(req,res)=>{if(!exact(req.body,['code'])) {res.sendStatus(400);return;}res.json(await store.preview(res.locals.owner,req.body.code));}));
  owner.post('/api/devices/:id/approve',route(async(req,res)=>{if(!exact(req.body,['grant'])) {res.sendStatus(400);return;}await store.approve(res.locals.owner,String(req.params.id),req.body.grant as HostedGrant);notify?.(res.locals.owner);res.sendStatus(204);}));
  owner.get('/api/devices',route(async(_req,res)=>{const owner=res.locals.owner as HostedOwner;const bindings=await store.list(owner);res.json({bindings:bindings.map(binding=>({...binding,connectorOnline:brokers?brokers.online(owner,binding):null}))});}));
  owner.post('/api/devices/:id/revoke',route(async(req,res)=>{await store.revokeDevice(res.locals.owner,String(req.params.id));notify?.(res.locals.owner);res.sendStatus(204);}));
  owner.post('/api/devices/:id/bindings/:binding/revoke',route(async(req,res)=>{await store.revoke(res.locals.owner,String(req.params.id),String(req.params.binding));notify?.(res.locals.owner);res.sendStatus(204);}));
  if(brokers) {
    mountDelegation(device,store,brokers);
    owner.get('/api/manager',route(async(_req,res)=>{
      const owner=res.locals.owner,settings=await store.managerSettings(owner);
      const launchers=store.launchers && settings.bindings.length ? await store.launchers.list(owner,settings.version) : [];
      res.json({...settings,...(launchers.length?{launchers}:{})});
    }));
    const launchers=store.launchers;
    if(launchers) {
      owner.post('/api/manager/launchers',route(async(req,res)=>{
        const owner=res.locals.owner;
        await launchers.change(owner,(await store.manager(owner))?.version??null,req.body);
        notify?.(owner);
        res.sendStatus(204);
      }));
      for(const op of ['issue','redeem'] as const) device.post('/api/launchers/'+op,route(async(req,res)=>{
        const key=/^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.get('Authorization')??'')?.[1];
        if(!key){res.sendStatus(401);return;}
        if(op==='issue') {res.json(await launchers.issue(key,req.body));return;}
        const result=await launchers.redeem(key,req.body);
        notify?.(result.owner);
        res.json(result.device);
      }));
    }
    owner.post('/api/manager',route(async(req,res)=>{
      if(!exact(req.body,['version','bindings'])) {res.sendStatus(400);return;}
      await store.setManager(res.locals.owner,req.body.version,req.body.bindings);
      notify?.(res.locals.owner);
      res.sendStatus(204);
    }));
    const instructions=new HostedInstructions(store,brokers);
    owner.get('/api/devices/:id/bindings/:binding/status',route(async(req,res)=>{
      if(!exact(req.query,['sessionId','generation'])) {res.sendStatus(400);return;}
      res.json(await instructions.status(res.locals.owner,String(req.params.id),String(req.params.binding),req.query as any));
    }));
    owner.post('/api/devices/:id/bindings/:binding/instructions',route(async(req,res)=>{
      if(!exact(req.body,['sessionId','generation','instruction','requestId'])) {res.sendStatus(400);return;}
      res.json(await instructions.send(res.locals.owner,String(req.params.id),String(req.params.binding),req.body as any));
    }));
  }
  device.post('/api/devices/start',route(async(req,res)=>{if(!exact(req.body,['proof','bindings'])) {res.sendStatus(400);return;}res.status(201).json(await store.start(req.body as {proof:string;bindings:HostedDescriptor[]}));}));
  for (const operation of ['poll','claim'] as const) device.post('/api/devices/:id/'+operation,route(async(req,res)=>{const match=/^Bearer ([A-Za-z0-9_-]+)$/.exec(req.get('Authorization')??'');if(!match) {res.sendStatus(401);return;}const id=String(req.params.id);const result=await store[operation](id,match[1]);if(operation==='claim'){const owner=await store.claimedOwner(id,match[1]);if(owner)notify?.(owner);}res.json(result);}));
  device.post('/api/devices/:id/bindings/:binding/authorize',route(async(req,res)=>{
    const match=/^Bearer ([A-Za-z0-9_-]+)$/.exec(req.get('Authorization')??'');
    if(!match) {res.sendStatus(401);return;}
    if(!exact(req.body,['sessionId','generation'])) {res.sendStatus(400);return;}
    const current=await store.authorize(String(req.params.id),String(req.params.binding),match[1],req.body.sessionId,req.body.generation);
    if(!current) {res.sendStatus(401);return;}
    res.json({sessionId:current.sessionId,generation:current.generation,grant:current.grant});
  }));
  if (brokers) for (const operation of ['poll-operations','result'] as const) device.post('/api/devices/:id/bindings/:binding/'+operation,route(async(req,res)=>{
    const match=/^Bearer ([A-Za-z0-9_-]+)$/.exec(req.get('Authorization')??'');
    if(!match) {res.sendStatus(401);return;}
    const keys=operation==='result'?['sessionId','generation','requestId','result']:['sessionId','generation'];
    if(!exact(req.body,keys)) {res.sendStatus(400);return;}
    try {
      if(operation==='poll-operations') res.json({request:await brokers.poll(String(req.params.id),String(req.params.binding),match[1],req.body.sessionId,req.body.generation)});
      else {await brokers.result(String(req.params.id),String(req.params.binding),match[1],req.body.sessionId,req.body.generation,req.body.requestId,req.body.result);res.json({ok:true});}
    } catch {res.sendStatus(401);}
  }));
  if(events) for(const eventRoute of ['events','delayed-events'] as const) device.post('/api/devices/:id/bindings/:binding/'+eventRoute,route(async(req,res)=>{
    const match=/^Bearer ([A-Za-z0-9_-]+)$/.exec(req.get('Authorization')??'');if(!match){res.sendStatus(401);return;}
    if(!exact(req.body,['sessionId','generation','id','kind','occurredAt'])&&!exact(req.body,['sessionId','generation','id','kind','occurredAt','result'])){res.sendStatus(400);return;}
    try {const result=await events.record(String(req.params.id),String(req.params.binding),match[1],req.body as any,eventRoute==='delayed-events');if(result.inserted)notify?.(result.owner);res.json({ok:true});}catch(error){if(error instanceof HttpException && error.getStatus()===429){res.setHeader('Retry-After','60');res.sendStatus(429);}else res.sendStatus(401);}
  }));
  for (const app of [owner,device]) app.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>{const code=error instanceof HttpException ? error.getStatus() : 400;if(code===429)res.setHeader('Retry-After','60');res.status(code>=400&&code<600?code:400).json({error:'Request unavailable'});});
  return {owner,device};
}

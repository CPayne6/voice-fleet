import {createServer,type Server} from 'node:http';
import {resolve} from 'node:path';
import {existsSync} from 'node:fs';
import express from 'express';
import {Pool} from 'pg';
import {migrate} from './database';
import {HostedLaunchers} from './hosted-launchers';
import {HostedDevices} from './hosted-devices';
import {HostedBrokers} from './hosted-broker';
import {HostedEvents} from './hosted-events';
import {HostedEnvironments} from './hosted-environments';
import {HostedVoices} from './hosted-voice';
import {createHostedOwnerVerifier} from './hosted-auth';
import {createHostedHttp} from './hosted-http';
import {createSpeechService} from './speech';
import {attachHostedLive,notifyHostedOwner} from './hosted-live';
import {CopilotStore,migrateCopilot} from './copilot-store';
import {CopilotService} from './copilot-service';

type Env=NodeJS.ProcessEnv;
export function hostedConfig(env:Env){
 const origin=(value:string|undefined)=>{if(!value)throw Error('Hosted origin required');const u=new URL(value);if(u.protocol!=='https:'||u.origin!==value||u.username||u.password)throw Error('Invalid hosted origin');return value;};
 const ownerOrigin=origin(env.FLEET_HOSTED_OWNER_ORIGIN),deviceOrigin=origin(env.FLEET_HOSTED_DEVICE_ORIGIN);if(ownerOrigin===deviceOrigin)throw Error('Separate hosted origins required');
 const team=env.CF_ACCESS_TEAM,audience=env.CF_ACCESS_AUD;
 if(!team||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(team)||!audience?.trim()||!env.PGHOST)throw Error('Hosted authentication and database configuration required');
 const port=(value:string|undefined,defaultPort:number)=>{if(value!==undefined&&!/^\d{1,5}$/.test(value))throw Error('Invalid port');const n=value===undefined?defaultPort:Number(value);if(n<1||n>65535)throw Error('Invalid port');return n;};
 const ownerPort=port(env.FLEET_HOSTED_OWNER_PORT,3210),devicePort=port(env.FLEET_HOSTED_DEVICE_PORT,3212);if(ownerPort===devicePort)throw Error('Separate ports required');
 let connectArchive:{url:string;sha256:string;supportsEdits?:boolean}|undefined;
 const editSupport=env.FLEET_CONNECT_ARCHIVE_SUPPORTS_EDITS;
 if(editSupport!==undefined&&editSupport!==''&&editSupport!=='1')throw Error('Invalid connect archive edit capability');
 if(editSupport==='1'&&(!env.FLEET_CONNECT_ARCHIVE_URL||!env.FLEET_CONNECT_ARCHIVE_SHA256))throw Error('Pinned connect archive required for edit capability');
 if(env.FLEET_CONNECT_ARCHIVE_URL||env.FLEET_CONNECT_ARCHIVE_SHA256){
  if(!env.FLEET_CONNECT_ARCHIVE_URL||!/^[a-f0-9]{64}$/.test(env.FLEET_CONNECT_ARCHIVE_SHA256??''))throw Error('Invalid connect archive');
  const url=new URL(env.FLEET_CONNECT_ARCHIVE_URL);if(url.origin!==deviceOrigin||url.protocol!=='https:'||url.username||url.password||url.hash||url.search)throw Error('Invalid connect archive');
  connectArchive={url:url.href,sha256:env.FLEET_CONNECT_ARCHIVE_SHA256!,...(editSupport==='1'?{supportsEdits:true}:{})};
 }
 const values=[env.FLEET_COPILOT_CLIENT_ID,env.FLEET_COPILOT_CLIENT_SECRET,env.FLEET_COPILOT_KEY];let copilot:{clientId:string;clientSecret:string;key:Buffer}|undefined;if(values.some(Boolean)){const [clientId,clientSecret,keyText]=values;if(!clientId||!clientSecret||!keyText)throw Error('Incomplete Copilot configuration');const key=Buffer.from(keyText,'base64');if(key.length!==32||key.toString('base64')!==keyText)throw Error('Invalid Copilot key');copilot={clientId,clientSecret,key};}
 return {copilot,ownerOrigin,deviceOrigin,ownerPort,devicePort,issuer:`https://${team}.cloudflareaccess.com`,audience,connectArchive};
}
export async function startHosted(env:Env=process.env){
 const config=hostedConfig(env);const ui=resolve(__dirname,env.FLEET_UI??'../../client/dist');if(!existsSync(resolve(ui,'login.html'))||!existsSync(resolve(ui,'index.html')))throw Error('Hosted UI unavailable');
 const pool=new Pool();let ownerServer:Server|undefined,deviceServer:Server|undefined;
 const environments=HostedEnvironments.load(pool,env.FLEET_HOSTED_ENVIRONMENTS_FILE,config.issuer);
 const client=await pool.connect();try{await migrate(sql=>client.query(sql));if(config.copilot){await client.query('BEGIN');try{await client.query("SELECT pg_advisory_xact_lock(hashtext('voice-fleet-copilot'))");await migrateCopilot(sql=>client.query(sql));await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}}}catch(error){client.release();await pool.end();throw error;}client.release();
 const copilot=config.copilot?new CopilotService(new CopilotStore(pool),{clientId:config.copilot.clientId,clientSecret:config.copilot.clientSecret,callback:config.ownerOrigin+'/api/copilot/callback'},config.copilot.key):undefined;
 const devices=new HostedDevices(pool,config.ownerOrigin,HostedLaunchers.load(pool,env.FLEET_AGENT_LAUNCHERS_FILE,config.issuer)),brokers=new HostedBrokers(devices),events=new HostedEvents(pool,devices.launchers?.revisions),voices=new HostedVoices(brokers,events,copilot,environments);
 const verify=createHostedOwnerVerifier({issuer:config.issuer,audience:config.audience});
 let io:ReturnType<typeof attachHostedLive>|undefined;
 const apps=createHostedHttp(devices,verify,config.ownerOrigin,brokers,events,owner=>{if(io)notifyHostedOwner(io,owner);},voices,{deviceOrigin:config.deviceOrigin,...(config.connectArchive?{connectArchive:config.connectArchive}:{})},async()=>{await pool.query('SELECT 1');},copilot,createSpeechService(env.FLEET_LOCAL_SPEECH==='1'),environments);
 apps.owner.get(['/', '/device'],(_req,res)=>res.sendFile(resolve(ui,'login.html')));apps.owner.use(express.static(ui,{index:'index.html'}));
 ownerServer=createServer(apps.owner);deviceServer=createServer(apps.device);io=attachHostedLive(ownerServer,config.ownerOrigin,verify);
 const listen=(server:Server,port:number)=>new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
 try{await listen(ownerServer,config.ownerPort);await listen(deviceServer,config.devicePort);}catch(error){await new Promise<void>(r=>io!.close(()=>r()));if(deviceServer.listening)await new Promise<void>(r=>deviceServer!.close(()=>r()));await voices.close();await pool.end();throw error;}
 let closed=false;return {close:async()=>{if(closed)return;closed=true;await voices.close();await new Promise<void>(r=>io!.close(()=>r()));await new Promise<void>(r=>deviceServer!.close(()=>r()));await pool.end();}};
}
if(require.main===module) void startHosted().then(service=>{for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void service.close().then(()=>process.exit(0),()=>process.exit(1));});}).catch(()=>{console.error('Hosted startup failed');process.exitCode=1;});

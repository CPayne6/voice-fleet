import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { ownerMarker } from './owner-marker';
import type { HostedOwner } from './hosted-devices';

/** Hosted sockets are authenticated and joined only to the verified owner's private room. */
export function attachHostedLive(server:HttpServer,origin:string,verify:(token:string)=>Promise<HostedOwner>):Server {
 const parsed=new URL(origin);if(parsed.protocol!=='https:' || parsed.origin!==origin) throw Error('Invalid owner origin');
 const io=new Server(server,{serveClient:false});
 io.use(async(socket,next)=>{
  if(socket.handshake.headers.origin!==origin) return next(new Error('Invalid origin'));
  const token=socket.handshake.headers['cf-access-jwt-assertion'];if(typeof token!=='string') return next(new Error('Authentication required'));
  try{
   const owner=await verify(token); const payload=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8')) as {exp?:unknown};
   if(typeof payload.exp!=='number'||!Number.isFinite(payload.exp)||payload.exp*1000<=Date.now()) return next(new Error('Invalid expiry'));
   await socket.join(ownerMarker(owner.issuer,owner.subject));
   let timer:ReturnType<typeof setTimeout>;
   const expire=()=>{const ms=(payload.exp as number)*1000-Date.now();if(ms<=0) socket.disconnect(true); else timer=setTimeout(expire,Math.min(ms,2147483647));};
   expire();socket.once('disconnect',()=>clearTimeout(timer));next();
  }catch{next(new Error('Authentication failed'));}
 });
 return io;
}
export function notifyHostedOwner(io:Server,owner:HostedOwner):void {io.to(ownerMarker(owner.issuer,owner.subject)).emit('changed');}

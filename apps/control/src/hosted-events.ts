import {createHash,randomUUID} from 'node:crypto';
import {ConflictException} from '@nestjs/common';
import type {HostedOwner} from './hosted-devices';
import type {PairedKind,PairedEvent,PairedResult} from './paired-events';
type Database={query(sql:string,params?:any[]):Promise<{rows:any[]}>};
export class HostedEvents {
 constructor(private readonly db:Database) {}
 async record(deviceId:string,bindingId:string,proof:string,input:{sessionId:string;generation:string;id:string;kind:PairedKind;occurredAt:string;result?:PairedResult}):Promise<{owner:HostedOwner;inserted:boolean}>{
  if(!/^[a-f0-9-]{36}$/i.test(deviceId)||!/^[a-f0-9-]{36}$/i.test(bindingId)||!/^[A-Za-z0-9_-]{43}$/.test(proof)||!input||typeof input.sessionId!=='string'||typeof input.generation!=='string'||typeof input.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.id)||!['started','progress','completed','failed','blocked'].includes(input.kind)||(input.result!==undefined && !((input.kind==='completed' && ['edit_checked_js','edit_checked'].includes(input.result)) || (input.kind==='failed' && input.result==='edit_unavailable'))) || typeof input.occurredAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(input.occurredAt)||!Number.isFinite(Date.parse(input.occurredAt)))throw new ConflictException('Invalid event');
  const hash=createHash('sha256').update('proof\0'+proof).digest('hex');
  const {rows}=await this.db.query(`WITH authorized AS (
   SELECT b.id,d.issuer,d.subject FROM identity.hosted_bindings b JOIN identity.hosted_devices d ON d.id=b.device_id
   WHERE d.id=$1 AND b.id=$2 AND d.proof_hash=$3 AND b.session_id=$4 AND b.generation=$5 AND d.status='claimed' AND b.revoked_at IS NULL AND ($9::text IS NULL OR d.grant_kind='followup') FOR UPDATE OF b,d
  ), rate AS (
   INSERT INTO identity.hosted_event_limits(binding_id,window_start,attempts) SELECT id,now(),1 FROM authorized
   ON CONFLICT(binding_id) DO UPDATE SET attempts=CASE WHEN identity.hosted_event_limits.window_start<=now()-interval '1 minute' THEN 1 ELSE identity.hosted_event_limits.attempts+1 END,window_start=CASE WHEN identity.hosted_event_limits.window_start<=now()-interval '1 minute' THEN now() ELSE identity.hosted_event_limits.window_start END RETURNING attempts
  ), inserted AS (
   INSERT INTO identity.hosted_events(binding_id,event_id,kind,occurred_at,result) SELECT id,$6,$7,$8::timestamptz,$9 FROM authorized WHERE (SELECT attempts FROM rate)<=60 AND $8::timestamptz>=now()-interval '5 minutes' AND $8::timestamptz<=now()+interval '30 seconds' ON CONFLICT(binding_id,event_id) DO NOTHING RETURNING sequence
  ) SELECT (SELECT issuer FROM authorized) issuer,(SELECT subject FROM authorized) subject,(SELECT attempts FROM rate) attempts,(SELECT count(*) FROM inserted) inserted,($8::timestamptz>=now()-interval '5 minutes' AND $8::timestamptz<=now()+interval '30 seconds') timely`,[deviceId,bindingId,hash,input.sessionId,input.generation,input.id,input.kind,input.occurredAt,input.result??null]);
  const row=rows[0];if(!row.issuer||!row.subject||Number(row.attempts)>60||!row.timely)throw new ConflictException('Event unavailable');return {owner:{issuer:row.issuer,subject:row.subject},inserted:Number(row.inserted)>0};
 }
 async pending(owner:HostedOwner):Promise<PairedEvent[]>{
  await this.db.query("DELETE FROM identity.hosted_events e USING identity.hosted_bindings b,identity.hosted_devices d WHERE e.binding_id=b.id AND b.device_id=d.id AND d.issuer=$1 AND d.subject=$2 AND e.created_at<now()-interval '48 hours'",[owner.issuer,owner.subject]);
  const {rows}=await this.db.query(`SELECT e.sequence,b.id,b.display_name,e.kind,e.result FROM identity.hosted_events e JOIN identity.hosted_bindings b ON b.id=e.binding_id JOIN identity.hosted_devices d ON d.id=b.device_id WHERE d.issuer=$1 AND d.subject=$2 AND d.status='claimed' AND b.revoked_at IS NULL AND e.delivered_at IS NULL AND e.created_at>=now()-interval '24 hours' AND (e.result IS NULL OR d.grant_kind='followup') AND 1=(SELECT count(*) FROM identity.hosted_bindings x JOIN identity.hosted_devices y ON y.id=x.device_id WHERE y.issuer=d.issuer AND y.subject=d.subject AND y.status='claimed' AND x.revoked_at IS NULL AND x.display_name=b.display_name) ORDER BY e.sequence LIMIT 100`,[owner.issuer,owner.subject]);
  return rows.map(r=>({sequence:String(r.sequence),pairingId:r.id,alias:r.display_name,kind:r.kind,...(r.result?{result:r.result}:{})}));
 }
 async claim(owner:HostedOwner,event:PairedEvent):Promise<string|null>{
  const token=randomUUID();
  const {rows}=await this.db.query(`UPDATE identity.hosted_events e SET claim_token=$6,claim_until=now()+interval '30 seconds' FROM identity.hosted_bindings b JOIN identity.hosted_devices d ON d.id=b.device_id WHERE e.sequence=$1 AND e.binding_id=$2 AND e.delivered_at IS NULL AND (e.claim_until IS NULL OR e.claim_until<=now()) AND e.created_at>=now()-interval '24 hours' AND b.id=e.binding_id AND b.display_name=$3 AND b.revoked_at IS NULL AND d.status='claimed' AND (e.result IS NULL OR d.grant_kind='followup') AND d.issuer=$4 AND d.subject=$5 AND 1=(SELECT count(*) FROM identity.hosted_bindings x JOIN identity.hosted_devices y ON y.id=x.device_id WHERE y.issuer=d.issuer AND y.subject=d.subject AND y.status='claimed' AND x.revoked_at IS NULL AND x.display_name=b.display_name) RETURNING e.sequence`,[event.sequence,event.pairingId,event.alias,owner.issuer,owner.subject,token]);return rows.length?token:null;
 }
 async valid(owner:HostedOwner,event:PairedEvent,token:string):Promise<boolean>{
  const {rows}=await this.db.query(`SELECT e.sequence FROM identity.hosted_events e JOIN identity.hosted_bindings b ON b.id=e.binding_id JOIN identity.hosted_devices d ON d.id=b.device_id WHERE e.sequence=$1 AND e.binding_id=$2 AND e.claim_token=$6 AND e.claim_until>now() AND e.delivered_at IS NULL AND b.display_name=$3 AND b.revoked_at IS NULL AND d.status='claimed' AND (e.result IS NULL OR d.grant_kind='followup') AND d.issuer=$4 AND d.subject=$5 AND 1=(SELECT count(*) FROM identity.hosted_bindings x JOIN identity.hosted_devices y ON y.id=x.device_id WHERE y.issuer=d.issuer AND y.subject=d.subject AND y.status='claimed' AND x.revoked_at IS NULL AND x.display_name=b.display_name)`,[event.sequence,event.pairingId,event.alias,owner.issuer,owner.subject,token]);return rows.length>0;
 }
 async confirm(owner:HostedOwner,event:PairedEvent,token:string):Promise<boolean>{
  const {rows}=await this.db.query(`UPDATE identity.hosted_events e SET delivered_at=now(),claim_token=NULL,claim_until=NULL FROM identity.hosted_bindings b JOIN identity.hosted_devices d ON d.id=b.device_id WHERE e.sequence=$1 AND e.binding_id=$2 AND e.claim_token=$6 AND e.claim_until>now() AND e.delivered_at IS NULL AND b.id=e.binding_id AND b.display_name=$3 AND b.revoked_at IS NULL AND d.status='claimed' AND (e.result IS NULL OR d.grant_kind='followup') AND d.issuer=$4 AND d.subject=$5 AND 1=(SELECT count(*) FROM identity.hosted_bindings x JOIN identity.hosted_devices y ON y.id=x.device_id WHERE y.issuer=d.issuer AND y.subject=d.subject AND y.status='claimed' AND x.revoked_at IS NULL AND x.display_name=b.display_name) RETURNING e.sequence`,[event.sequence,event.pairingId,event.alias,owner.issuer,owner.subject,token]);return rows.length>0;
 }
 async unclaim(owner:HostedOwner,event:PairedEvent,token:string):Promise<void>{
  await this.db.query(`UPDATE identity.hosted_events e SET claim_token=NULL,claim_until=NULL FROM identity.hosted_bindings b JOIN identity.hosted_devices d ON d.id=b.device_id WHERE e.sequence=$1 AND e.binding_id=$2 AND e.claim_token=$3 AND b.id=e.binding_id AND d.issuer=$4 AND d.subject=$5`,[event.sequence,event.pairingId,token,owner.issuer,owner.subject]);
 }
 async release(owner:HostedOwner,event:PairedEvent):Promise<void>{
  await this.db.query('UPDATE identity.hosted_events e SET delivered_at=NULL FROM identity.hosted_bindings b JOIN identity.hosted_devices d ON d.id=b.device_id WHERE e.sequence=$1 AND e.binding_id=$2 AND b.id=e.binding_id AND d.issuer=$3 AND d.subject=$4',[event.sequence,event.pairingId,owner.issuer,owner.subject]);
 }
 async markDelivered(owner:HostedOwner,event:PairedEvent):Promise<boolean>{
  const {rows}=await this.db.query(`UPDATE identity.hosted_events e SET delivered_at=now() FROM identity.hosted_bindings b JOIN identity.hosted_devices d ON d.id=b.device_id WHERE e.sequence=$1 AND e.binding_id=$2 AND e.delivered_at IS NULL AND e.created_at>=now()-interval '24 hours' AND b.id=e.binding_id AND b.display_name=$3 AND b.revoked_at IS NULL AND d.status='claimed' AND (e.result IS NULL OR d.grant_kind='followup') AND d.issuer=$4 AND d.subject=$5 AND 1=(SELECT count(*) FROM identity.hosted_bindings x JOIN identity.hosted_devices y ON y.id=x.device_id WHERE y.issuer=d.issuer AND y.subject=d.subject AND y.status='claimed' AND x.revoked_at IS NULL AND x.display_name=b.display_name) RETURNING e.sequence`,[event.sequence,event.pairingId,event.alias,owner.issuer,owner.subject]);return rows.length>0;
 }
}

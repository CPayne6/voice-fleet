import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import type {HostedLaunchers} from './hosted-launchers';
export const validChild=(slot:number)=>`(d.launcher_version IS NULL OR EXISTS (
  SELECT 1 FROM identity.active_launchers a WHERE a.version=d.launcher_version
  AND a.issuer=d.issuer AND a.subject=d.subject AND a.catalog_hash=ANY($${slot}::text[])))`;
type Database={query(sql:string,params?:any[]):Promise<{rows:any[]}>};
export type HostedOwner={issuer:string;subject:string};
export type HostedGrant='read'|'followup';
type ManagerBinding = { id:string; deviceId:string; sessionId:string; generation:string };
export type HostedDescriptor={provider:'claude'|'codex';displayName:string;sessionId:string;generation:string};
const digest=(domain:string,value:string)=>createHash('sha256').update(domain+'\0'+value,'utf8').digest('hex');
const uuid=(value:unknown):value is string=>typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const proofOk=(value:unknown):value is string=>typeof value==='string' && /^[A-Za-z0-9_-]{43}$/.test(value) && Buffer.from(value,'base64url').toString('base64url')===value;
const field=(value:unknown):value is string=>typeof value==='string' && value.length>0 && value.length<=200 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value);
function ownerOk(owner:HostedOwner) { if (!owner || !field(owner.issuer) || !field(owner.subject)) throw Error('Invalid authenticated owner'); }
function descriptors(value:unknown): HostedDescriptor[] {
  if (!Array.isArray(value) || !value.length || value.length>10) throw Error('Invalid device bindings');
  const seen=new Set<string>();
  return value.map(entry=>{
    if (!entry || typeof entry!=='object' || Object.keys(entry).sort().join(',')!=='displayName,generation,provider,sessionId' ||
      !['claude','codex'].includes(entry.provider) || typeof entry.displayName!=='string' || entry.displayName.length>32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(entry.displayName) || !field(entry.sessionId) || !field(entry.generation)) throw Error('Invalid device binding');
    const key=JSON.stringify([entry.provider,entry.sessionId,entry.generation]);
    if (seen.has(key)) throw Error('Duplicate device binding'); seen.add(key);
    return {provider:entry.provider,displayName:entry.displayName,sessionId:entry.sessionId,generation:entry.generation};
  });
}
export class HostedDevices {
  constructor(private readonly db:Database, private readonly ownerOrigin:string, readonly launchers?:HostedLaunchers) {
    const url=new URL(ownerOrigin);
    if (url.protocol!=='https:' || url.username || url.password || url.pathname!=='/' || url.search || url.hash) throw Error('Invalid hosted owner origin');
    this.ownerOrigin=url.origin;
  }
  private async throttle(bucket:string,limit:number) {
    const {rows}=await this.db.query(`INSERT INTO identity.hosted_throttle(bucket,window_start,attempts) VALUES ($1,now(),1)
      ON CONFLICT (bucket) DO UPDATE SET attempts=CASE WHEN identity.hosted_throttle.window_start <= now()-interval '1 minute' THEN 1 ELSE identity.hosted_throttle.attempts+1 END,
      window_start=CASE WHEN identity.hosted_throttle.window_start <= now()-interval '1 minute' THEN now() ELSE identity.hosted_throttle.window_start END RETURNING attempts`,[bucket]);
    if (Number(rows[0].attempts)>limit) throw new HttpException('Try again later',429);
  }
  async start(input:{proof:string;bindings:HostedDescriptor[]}) {
    await this.throttle('start',200);
    if (!input || !proofOk(input.proof)) throw Error('Invalid device request');
    const bindings=descriptors(input.bindings), code=randomBytes(16).toString('hex');
    const {rows}=await this.db.query(`INSERT INTO identity.hosted_devices(proof_hash,code_hash,descriptors,expires_at)
      VALUES ($1,$2,$3::jsonb,now()+interval '10 minutes') RETURNING id,expires_at`,[digest('proof',input.proof),digest('code',code),JSON.stringify(bindings)]);
    const formatted=code.match(/.{8}/g)!.join('-');
    return {id:rows[0].id,code:formatted,verificationUri:this.ownerOrigin+'/device?code='+formatted,expiresAt:new Date(rows[0].expires_at).toISOString(),intervalSeconds:5};
  }
  async preview(owner:HostedOwner, code:string) {
    ownerOk(owner); await this.throttle('owner:'+digest('owner',owner.issuer+'\0'+owner.subject),20);
    if (typeof code!=='string' || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:[ -][a-f0-9]{8}){3})$/i.test(code)) throw new NotFoundException('Device unavailable');
    const {rows}=await this.db.query(`SELECT id,descriptors,expires_at FROM identity.hosted_devices WHERE code_hash=$1 AND status='pending' AND expires_at>now()`,[digest('code',code.replace(/[ -]/g,'').toLowerCase())]);
    if (!rows.length) throw new NotFoundException('Device unavailable');
    await this.db.query(`INSERT INTO identity.hosted_previews(device_id,issuer,subject,expires_at) VALUES ($1,$2,$3,now()+interval '5 minutes') ON CONFLICT (device_id,issuer,subject) DO UPDATE SET expires_at=EXCLUDED.expires_at`,[rows[0].id,owner.issuer,owner.subject]);
    return {id:rows[0].id,bindings:rows[0].descriptors,expiresAt:new Date(rows[0].expires_at).toISOString()};
  }
  async approve(owner:HostedOwner,id:string,grant:HostedGrant) {
    ownerOk(owner); if (!uuid(id) || !['read','followup'].includes(grant)) throw new ConflictException('Device unavailable');
    const {rows}=await this.db.query(`WITH approved AS (
      UPDATE identity.hosted_devices SET status='approved',issuer=$2,subject=$3,grant_kind=$4
      WHERE id=$1 AND status='pending' AND expires_at>now() AND EXISTS (SELECT 1 FROM identity.hosted_previews p WHERE p.device_id=identity.hosted_devices.id AND p.issuer=$2 AND p.subject=$3 AND p.expires_at>now()) RETURNING id,descriptors
    ), bindings AS (
      INSERT INTO identity.hosted_bindings(device_id,provider,display_name,session_id,generation)
      SELECT approved.id,entry->>'provider',entry->>'displayName',entry->>'sessionId',entry->>'generation'
      FROM approved CROSS JOIN LATERAL jsonb_array_elements(approved.descriptors) entry RETURNING id
    ) SELECT (SELECT count(*) FROM approved)::int AS count,(SELECT count(*) FROM bindings)::int AS bindings`,[id,owner.issuer,owner.subject,grant]);
    if (!rows[0].count || !rows[0].bindings) throw new ConflictException('Device unavailable');
  }
  async poll(id:string,proof:string) {
    await this.throttle('poll',600);
    if (!uuid(id) || !proofOk(proof)) throw new NotFoundException('Device unavailable');
    const {rows}=await this.db.query(`SELECT status,(expires_at<=now()) AS expired FROM identity.hosted_devices WHERE id=$1 AND proof_hash=$2`,[id,digest('proof',proof)]);
    if (!rows.length) throw new NotFoundException('Device unavailable');
    const row=rows[0]; return {status:row.status==='revoked'?'revoked':row.expired && row.status!=='claimed'?'expired':row.status,intervalSeconds:5};
  }
  async claim(id:string,proof:string) {
    await this.throttle('claim',120);
    if (!uuid(id) || !proofOk(proof)) throw new ConflictException('Device unavailable');
    const {rows}=await this.db.query(`UPDATE identity.hosted_devices SET status='claimed' WHERE launcher_version IS NULL AND id=$1 AND proof_hash=$2 AND (status='claimed' OR (status='approved' AND expires_at>now())) RETURNING id,grant_kind`,[id,digest('proof',proof)]);
    if (!rows.length) throw new ConflictException('Device unavailable');
    const result=await this.db.query(`SELECT id,provider,display_name,session_id,generation FROM identity.hosted_bindings WHERE device_id=$1 AND revoked_at IS NULL ORDER BY id`,[id]);
    return {id,bindings:result.rows.map(row=>({id:row.id,provider:row.provider,displayName:row.display_name,sessionId:row.session_id,generation:row.generation,grant:rows[0].grant_kind as HostedGrant}))};
  }
  async claimedOwner(id:string,proof:string):Promise<HostedOwner|null> {
    if(!uuid(id)||!proofOk(proof)) return null;
    const {rows}=await this.db.query("SELECT issuer,subject FROM identity.hosted_devices WHERE launcher_version IS NULL AND id=$1 AND proof_hash=$2 AND status='claimed'",[id,digest('proof',proof)]);
    return rows.length?{issuer:rows[0].issuer,subject:rows[0].subject}:null;
  }
  async list(owner:HostedOwner) {
    ownerOk(owner);
    const {rows}=await this.db.query(`SELECT d.id AS device_id,b.id,b.provider,b.display_name,b.session_id,b.generation,d.grant_kind,d.status,d.launcher_version
      FROM identity.hosted_devices d JOIN identity.hosted_bindings b ON b.device_id=d.id
      WHERE d.issuer=$1 AND d.subject=$2 AND d.status IN ('approved','claimed') AND b.revoked_at IS NULL AND ${validChild(3)} ORDER BY d.created_at DESC,b.id`,[owner.issuer,owner.subject,this.launchers?.revisions??[]]);
    return rows.map(row=>({deviceId:row.device_id,id:row.id,provider:row.provider,displayName:row.display_name,sessionId:row.session_id,generation:row.generation,grant:row.grant_kind,status:row.status,...(row.launcher_version?{automatic:true}:{})}));
  }
  // The first snapshot is the manager. Each subsequent snapshot is an explicit delegation target.
  // Keep a tombstone version after disabling so an old browser tab cannot restore an old grant.
  async managerSettings(owner:HostedOwner) {
    ownerOk(owner);
    const {rows}=await this.db.query(`SELECT version, CASE WHEN NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(m.bindings) x WHERE NOT EXISTS (
        SELECT 1 FROM identity.hosted_bindings b JOIN identity.hosted_devices d ON d.id=b.device_id
        WHERE d.issuer=m.issuer AND d.subject=m.subject AND d.status='claimed' AND d.grant_kind='followup'
          AND b.revoked_at IS NULL AND b.id=(x->>'id')::uuid AND b.device_id=(x->>'deviceId')::uuid
          AND b.session_id=x->>'sessionId' AND b.generation=x->>'generation'
      )) THEN m.bindings END AS bindings
      FROM identity.hosted_managers m WHERE issuer=$1 AND subject=$2`,[owner.issuer,owner.subject]);
    const bindings:ManagerBinding[]=rows[0]?.bindings ?? [];
    return {version:(rows[0]?.version ?? null) as string|null,bindings};
  }

  async manager(owner:HostedOwner) {
    const {version,bindings}=await this.managerSettings(owner);
    if(!version || !bindings.length) return null;
    const children=this.launchers ? (await this.list(owner)).filter(row=>row.automatic).map(row=>row.id) : [];
    return {bindingId:bindings[0].id,targetBindingIds:[...bindings.slice(1).map(item=>item.id),...children.reverse()].slice(0,20),version};
  }

  async setManager(owner:HostedOwner,version:unknown,bindings:unknown) {
    ownerOk(owner);
    if((version!==null && !uuid(version)) || !Array.isArray(bindings) || bindings.length>21 ||
      bindings.some(item=>!item || Object.keys(item).sort().join(',')!=='deviceId,generation,id,sessionId' ||
        !uuid(item.id) || !uuid(item.deviceId) || !field(item.sessionId) || !field(item.generation)) ||
      new Set(bindings.map(item=>item.sessionId)).size!==bindings.length)
      throw new ConflictException('Invalid manager selection');
    if(bindings.length) {
      const available=await this.list(owner);
      for(const item of bindings) {
        if(!available.some(row=>!row.automatic && row.id===item.id && row.deviceId===item.deviceId && row.status==='claimed' &&
          row.grant==='followup' && row.sessionId===item.sessionId && row.generation===item.generation))
          throw new ConflictException('Manager selection unavailable');
      }
    }
    const args=[owner.issuer,owner.subject,bindings.length ? JSON.stringify(bindings) : null];
    const {rows}=version===null
      ? await this.db.query(`INSERT INTO identity.hosted_managers (issuer,subject,bindings)
          VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING version`,args)
      : await this.db.query(`UPDATE identity.hosted_managers SET bindings=$3,version=gen_random_uuid()
          WHERE issuer=$1 AND subject=$2 AND version=$4 RETURNING version`,[...args,version]);
    if(!rows.length) throw new ConflictException('Manager settings changed');
  }
  async revoke(owner:HostedOwner,deviceId:string,bindingId:string) {
    ownerOk(owner); if(!uuid(deviceId)||!uuid(bindingId)) throw new NotFoundException('Binding unavailable');
    const {rows}=await this.db.query(`UPDATE identity.hosted_bindings b SET revoked_at=now() FROM identity.hosted_devices d
      WHERE b.id=$1 AND b.device_id=$2 AND b.revoked_at IS NULL AND d.id=b.device_id AND d.issuer=$3 AND d.subject=$4 AND d.status IN ('approved','claimed') RETURNING b.id`,[bindingId,deviceId,owner.issuer,owner.subject]);
    if(!rows.length) throw new NotFoundException('Binding unavailable');
  }
  async revokeDevice(owner:HostedOwner,id:string) {
    ownerOk(owner); if(!uuid(id)) throw new NotFoundException('Device unavailable');
    const {rows}=await this.db.query(`UPDATE identity.hosted_devices SET status='revoked' WHERE id=$1 AND issuer=$2 AND subject=$3 AND status IN ('approved','claimed') RETURNING id`,[id,owner.issuer,owner.subject]);
    if(!rows.length) throw new NotFoundException('Device unavailable');
  }
  async authorizeBinding(bindingId:string,proof:string,sessionId:string,generation:string) {
    if(!uuid(bindingId)) return null;
    const {rows}=await this.db.query('SELECT device_id FROM identity.hosted_bindings WHERE id=$1',[bindingId]);
    return rows.length ? this.authorize(rows[0].device_id,bindingId,proof,sessionId,generation) : null;
  }
  async reserveInstruction(owner:HostedOwner,deviceId:string,bindingId:string,sessionId:string,generation:string,requestId:string):Promise<boolean> {
    ownerOk(owner);
    if(!uuid(deviceId)||!uuid(bindingId)||!field(sessionId)||!field(generation)||typeof requestId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(requestId)) return false;
    const {rows}=await this.db.query(`INSERT INTO identity.hosted_instruction_requests(binding_id,request_id)
      SELECT b.id,$7 FROM identity.hosted_bindings b JOIN identity.hosted_devices d ON d.id=b.device_id
      WHERE d.issuer=$1 AND d.subject=$2 AND d.id=$3 AND b.id=$4 AND b.session_id=$5 AND b.generation=$6 AND d.status='claimed' AND d.grant_kind='followup' AND b.revoked_at IS NULL AND ${validChild(8)}
      ON CONFLICT(binding_id,request_id) DO NOTHING RETURNING binding_id`,[owner.issuer,owner.subject,deviceId,bindingId,sessionId,generation,requestId,this.launchers?.revisions??[]]);
    return rows.length===1;
  }
  async authorize(deviceId:string,bindingId:string,proof:string,sessionId:string,generation:string) {
    if(!uuid(deviceId)||!uuid(bindingId)||!proofOk(proof)||!field(sessionId)||!field(generation)) return null;
    const {rows}=await this.db.query(`SELECT d.issuer,d.subject,d.grant_kind,b.id,b.provider,b.display_name,b.session_id,b.generation FROM identity.hosted_devices d JOIN identity.hosted_bindings b ON b.device_id=d.id
      WHERE d.id=$1 AND b.id=$2 AND d.proof_hash=$3 AND b.session_id=$4 AND b.generation=$5 AND d.status='claimed' AND b.revoked_at IS NULL AND ${validChild(6)}`,[deviceId,bindingId,digest('proof',proof),sessionId,generation,this.launchers?.revisions??[]]);
    if(!rows.length) return null; const row=rows[0];
    return {owner:{issuer:row.issuer as string,subject:row.subject as string},id:row.id as string,provider:row.provider as string,displayName:row.display_name as string,sessionId:row.session_id as string,generation:row.generation as string,grant:row.grant_kind as HostedGrant};
  }
}

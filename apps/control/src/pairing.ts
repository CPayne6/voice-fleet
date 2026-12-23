import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, NotFoundException, HttpException } from '@nestjs/common';

type Database = {query(sql: string, params?: any[]): Promise<{rows: any[]}>};
export type PairingGrant = 'read' | 'followup';
type Start = {displayName:string; sessionId:string; generation:string; proof:string};
const hash = (domain:string, value:string) => createHash('sha256').update(domain+'\0'+value,'utf8').digest('hex');
function validProof(proof:unknown): proof is string { return typeof proof === 'string' && /^[A-Za-z0-9_-]{43}$/.test(proof) && Buffer.from(proof,'base64url').length === 32 && Buffer.from(proof,'base64url').toString('base64url') === proof; }
function validId(id:unknown): id is string { return typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id); }
function safeField(value:unknown, max:number): value is string { return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value); }
function view(row:any) { return {id:row.id,displayName:row.display_name,sessionId:row.session_id,generation:row.generation,grant:row.grant_kind,status:row.status,expiresAt:new Date(row.expires_at).toISOString()}; }

export class PairingStore {
  constructor(private readonly db:Database, private readonly issuer:string, private readonly subject:string) {
    if (!safeField(issuer,500) || !safeField(subject,500)) throw Error('Invalid owner identity');
  }
  async start(input:Start) {
    if (!input || !(typeof input.displayName === 'string' && input.displayName.length <= 32 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(input.displayName)) || !safeField(input.sessionId,200) || !safeField(input.generation,200) || !validProof(input.proof)) throw Error('Invalid pairing request');
    const code=randomBytes(16).toString('hex');
    const {rows}=await this.db.query(`INSERT INTO identity.pairings(issuer,subject,display_name,session_id,generation,code_hash,proof_hash,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,now()+interval '10 minutes') RETURNING id,expires_at`,
      [this.issuer,this.subject,input.displayName,input.sessionId,input.generation,hash('code',code),hash('proof',input.proof)]);
    return {id:rows[0].id,code:code.match(/.{8}/g)!.join('-'),expiresAt:new Date(rows[0].expires_at).toISOString()};
  }
  async preview(code:string) {
    const {rows:limits}=await this.db.query(`INSERT INTO identity.pairing_attempts(issuer,subject,window_start,attempts)
      VALUES ($1,$2,now(),1) ON CONFLICT (issuer,subject) DO UPDATE SET
      attempts=CASE WHEN identity.pairing_attempts.window_start <= now()-interval '1 minute' THEN 1 ELSE identity.pairing_attempts.attempts+1 END,
      window_start=CASE WHEN identity.pairing_attempts.window_start <= now()-interval '1 minute' THEN now() ELSE identity.pairing_attempts.window_start END
      RETURNING attempts`,[this.issuer,this.subject]);
    if (Number(limits[0].attempts)>5) throw new HttpException('Try again later',429);
    if (typeof code !== 'string' || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:[ -][a-f0-9]{8}){3})$/i.test(code)) throw new NotFoundException('Pairing not found');
    code=code.replace(/[ -]/g,'').toLowerCase();
    const {rows}=await this.db.query(`SELECT * FROM identity.pairings WHERE issuer=$1 AND subject=$2 AND code_hash=$3 AND status='pending' AND expires_at > now()`,[this.issuer,this.subject,hash('code',code)]);
    if (!rows.length) throw new NotFoundException('Pairing not found');
    const item=view(rows[0]); return {id:item.id,displayName:item.displayName,sessionId:item.sessionId,generation:item.generation,expiresAt:item.expiresAt};
  }
  async approve(id:string, grant:PairingGrant) {
    if (!validId(id) || (grant!=='read' && grant!=='followup')) throw new ConflictException('Invalid approval');
    const {rows}=await this.db.query(`UPDATE identity.pairings SET status='approved',grant_kind=$4 WHERE issuer=$1 AND subject=$2 AND id=$3 AND status='pending' AND expires_at > now() RETURNING id`,[this.issuer,this.subject,id,grant]);
    if (!rows.length) throw new ConflictException('Pairing is unavailable');
  }
  async claim(id:string, proof:string) {
    if (!validId(id) || !validProof(proof)) throw new ConflictException('Pairing is unavailable');
    const {rows}=await this.db.query(`UPDATE identity.pairings SET status='claimed' WHERE issuer=$1 AND subject=$2 AND id=$3 AND proof_hash=$4 AND status='approved' AND expires_at > now() RETURNING id,session_id,generation,grant_kind`,[this.issuer,this.subject,id,hash('proof',proof)]);
    if (!rows.length) throw new ConflictException('Pairing is unavailable');
    return {id:rows[0].id,sessionId:rows[0].session_id,generation:rows[0].generation,grant:rows[0].grant_kind as PairingGrant};
  }
  async authorize(id:string,proof:string,sessionId:string,generation:string) {
    if (!validId(id) || !validProof(proof) || !safeField(sessionId,200) || !safeField(generation,200)) return null;
    const {rows}=await this.db.query(`SELECT id,session_id,generation,grant_kind FROM identity.pairings WHERE issuer=$1 AND subject=$2 AND id=$3 AND proof_hash=$4 AND session_id=$5 AND generation=$6 AND status='claimed'`,[this.issuer,this.subject,id,hash('proof',proof),sessionId,generation]);
    if (!rows.length) return null;
    return {id:rows[0].id,sessionId:rows[0].session_id,generation:rows[0].generation,grant:rows[0].grant_kind as PairingGrant};
  }
  /** Reserve before dispatch so a timeout or restart cannot replay an accepted write. */
  async reserveInstruction(id:string,sessionId:string,generation:string,requestId:string):Promise<boolean> {
    if(!validId(id)||!safeField(sessionId,200)||!safeField(generation,200)||typeof requestId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(requestId)) return false;
    const {rows}=await this.db.query(`INSERT INTO identity.paired_instruction_requests(pairing_id,request_id)
      SELECT id,$6 FROM identity.pairings WHERE issuer=$1 AND subject=$2 AND id=$3 AND session_id=$4 AND generation=$5 AND status='claimed' AND grant_kind='followup'
      ON CONFLICT(pairing_id,request_id) DO NOTHING RETURNING pairing_id`,[this.issuer,this.subject,id,sessionId,generation,requestId]);
    return rows.length===1;
  }
  async list() { const {rows}=await this.db.query(`SELECT * FROM identity.pairings WHERE issuer=$1 AND subject=$2 AND status IN ('approved','claimed') ORDER BY created_at DESC`,[this.issuer,this.subject]); return rows.map(view); }
  async revoke(id:string) {
    if (!validId(id)) throw new NotFoundException('Pairing not found');
    const {rows}=await this.db.query(`UPDATE identity.pairings SET status='revoked' WHERE issuer=$1 AND subject=$2 AND id=$3 AND status <> 'revoked' RETURNING id`,[this.issuer,this.subject,id]);
    if (!rows.length) throw new NotFoundException('Pairing not found');
  }
}

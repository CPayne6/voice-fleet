import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {ConflictException, ForbiddenException} from '@nestjs/common';
import {readPrivateConfig} from './connectors';
import type {HostedOwner} from './hosted-devices';

type Database={query(sql:string,params?:any[]):Promise<{rows:any[]}>};
type Scope=HostedOwner & {project:string; provider:'claude'|'codex'; workspaceHash:string; proofHash:string};
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const hashed=(v:unknown)=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
const proof=(v:unknown):v is string=>typeof v==='string' && /^[a-zA-Z0-9_-]{43}$/.test(v) && Buffer.from(v,'base64url').toString('base64url')===v;
const exact=(v:unknown,keys:string)=>v && typeof v==='object' && Object.keys(v).sort().join(',')===keys;
const same=(a:HostedOwner,b:HostedOwner)=>a.issuer===b.issuer && a.subject===b.subject;
const revision=(s:Scope)=>sha(JSON.stringify([s.issuer,s.subject,s.project,s.provider,s.workspaceHash,s.proofHash]));
function denied():never {throw new ForbiddenException();}

/** Separate launcher credentials are never installed into the agent or its manager. */
export class HostedLaunchers {
  private readonly catalog:Scope[]=[];
  readonly revisions:string[]=[];
  static load(db:Database,file:string|undefined,issuer:string) {
    return file===undefined ? undefined : new HostedLaunchers(db,readPrivateConfig(file),issuer);
  }
  constructor(private readonly db:Database,input:any,issuer:string) {
    if(!exact(input,'launchers') || !Array.isArray(input.launchers) || input.launchers.length>500) denied();
    for (const s of input.launchers) {
      if(!exact(s,'issuer,project,proofHash,provider,subject,workspaceHash') || s.issuer!==issuer ||
        typeof s.subject!=='string' || !s.subject.trim() || s.subject.length>200 ||
        typeof s.project!=='string' || s.project.length>24 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(s.project) ||
        !['codex','claude'].includes(s.provider) || !hashed(s.workspaceHash) || !hashed(s.proofHash) ||
        this.catalog.some(t=>s.proofHash===t.proofHash || (same(s,t) && s.project===t.project && s.provider===t.provider))) denied();
      this.catalog.push({...s});
      this.revisions.push(revision(s));
    }
  }
  async list(owner:HostedOwner,managerVersion:string|null) {
    const {rows}=await this.db.query('SELECT * FROM identity.launcher_grants WHERE issuer=$1 AND subject=$2',[owner.issuer,owner.subject]);
    return this.catalog.filter(s=>same(s,owner)).map(s=>{
      const {provider,project}=s;
      const prior=rows.find(r=>r.project===project && r.provider===provider);
      const active=!!managerVersion && prior?.manager_version===managerVersion && prior?.catalog_hash===revision(s);
      return {provider,project,revision:revision(s),version:prior?.version??null,active,shareAnswers:active && prior.share_answers};
    });
  }
  async change(owner:HostedOwner,managerVersion:string|null,body:any) {
    if(!exact(body,'allow,managerVersion,revision,shareAnswers,version') ||
       typeof body.allow!=='boolean' || typeof body.shareAnswers!=='boolean' ||
       !managerVersion || body.managerVersion!==managerVersion || (!body.allow && (body.shareAnswers || !body.version))) denied();
    const s=this.catalog.find(s=>same(s,owner) && revision(s)===body.revision);
    if(!s) denied();
    const args=[owner.issuer,owner.subject,s.project,s.provider,revision(s),body.allow?managerVersion:null,body.shareAnswers];
    const {rows}=body.version===null ?
      await this.db.query(`INSERT INTO identity.launcher_grants(issuer,subject,project,provider,catalog_hash,manager_version,share_answers)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING version`,args):
      await this.db.query(`UPDATE identity.launcher_grants SET version=gen_random_uuid(),catalog_hash=$5,manager_version=$6,share_answers=$7
        WHERE issuer=$1 AND subject=$2 AND project=$3 AND provider=$4 AND version::text=$8 RETURNING version`,[...args,body.version]);
    if(!rows.length) throw new ConflictException();
  }
  // Bind the ticket to a fresh child credential before handing it to the launcher.
  async issue(key:string,input:any) {
    if(!proof(key) || !exact(input,'childHash,project,provider,workspaceHash') || !hashed(input.childHash)) denied();
    const s=this.catalog.find(s=>s.proofHash===sha(key) && s.project===input.project &&
      s.provider===input.provider && s.workspaceHash===input.workspaceHash);
    if(!s || input.childHash===s.proofHash) denied();
    const ticket=randomBytes(32).toString('base64url');
    const {rows}=await this.db.query(`WITH expired AS (DELETE FROM identity.launcher_tickets WHERE expires_at<=now())
      INSERT INTO identity.launcher_tickets(ticket_hash,proof_hash,grant_version,expires_at)
      SELECT $1,$2,g.version,now()+interval '60 seconds' FROM identity.active_launchers g WHERE g.catalog_hash=$3
      AND (SELECT count(*) FROM identity.launcher_tickets t WHERE t.grant_version=g.version AND t.expires_at>now()) < 20
      ON CONFLICT DO NOTHING RETURNING expires_at`,[sha(ticket),input.childHash,revision(s)]);
    if(!rows.length) denied();
    return {ticket};
  }
  async redeem(child:string,input:any) {
    if(!proof(child) || !proof(input?.ticket) || (!exact(input,'ticket') && !(exact(input,'name,ticket') &&
      typeof input.name==='string' && input.name.length<=32 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(input.name)))) denied();
    const sessionId=randomUUID(),generation=randomUUID();
    const {rows}=await this.db.query(`WITH ticket AS (
        DELETE FROM identity.launcher_tickets WHERE ticket_hash=$1 AND proof_hash=$2 AND expires_at>now() RETURNING grant_version
      ), scope AS (
        SELECT g.* FROM identity.active_launchers g JOIN ticket t ON t.grant_version=g.version
        WHERE g.catalog_hash=ANY($3::text[])
        AND g.explicit_targets + (SELECT count(*) FROM identity.hosted_devices d
          JOIN identity.launcher_grants l ON l.version=d.launcher_version
          JOIN identity.hosted_bindings b ON b.device_id=d.id AND b.revoked_at IS NULL
          WHERE l.manager_version=g.manager_version AND d.status='claimed') < 20
      ), device AS (
        INSERT INTO identity.hosted_devices(issuer,subject,grant_kind,status,launcher_version,proof_hash,code_hash,descriptors,expires_at)
        SELECT issuer,subject,'followup','claimed',version,$4,$5,'[]'::jsonb,now() FROM scope
        RETURNING id
      ), binding AS (
        INSERT INTO identity.hosted_bindings(device_id,provider,display_name,session_id,generation)
        SELECT device.id,provider,coalesce($8::text,project)||'-'||left($6::text,7),$6,$7 FROM device CROSS JOIN scope RETURNING *
      ) SELECT b.*,s.issuer,s.subject,s.share_answers FROM binding b CROSS JOIN scope s`,
      [sha(input.ticket),sha(child),this.revisions,sha('proof\0'+child),sha('ticket\0'+input.ticket),sessionId,generation,
        input.name?.slice(0,24).replace(/-$/,'')??null]);
    if(!rows.length) denied();
    const row=rows[0];
    return {owner:{issuer:row.issuer,subject:row.subject},device:{id:row.device_id,bindings:[{id:row.id,sessionId,generation,
      displayName:row.display_name,provider:row.provider,grant:'followup',shareAnswers:row.share_answers}]}};
  }
}

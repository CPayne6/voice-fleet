import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { SessionConnectorError, type SessionConnector, type EnvironmentCapabilities } from '@fleet/core/dist/session-connector';
import { connectorsFromSettings, readPrivateConfig } from './connectors';
import type { HostedOwner } from './hosted-devices';

type Database = { query(sql:string, params?:any[]):Promise<{rows:any[]}> };
type Grant = { projects:string[]; canProvision:true };
type Entry = {
  config:Record<string,any>; revision:string; hash:string; capabilities:EnvironmentCapabilities;
  active?:{version:string; connector:SessionConnector; stop:AbortController};
};
const versions = new WeakMap<SessionConnector,string>();
export function environmentVersion(connector:SessionConnector) { return versions.get(connector); }
const ownerKey = (owner:HostedOwner) => JSON.stringify([owner.issuer,owner.subject]);
const noGrant = '00000000-0000-0000-0000-000000000000';
const exact = (value:any, keys:string[]) => value && typeof value==='object' && !Array.isArray(value)
  && Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
const validGrant = (g:Grant, limit:EnvironmentCapabilities) => g && g.canProvision===true && limit.canProvision
  && Array.isArray(g.projects) && g.projects.length>0 && new Set(g.projects).size===g.projects.length
  && g.projects.every(name=>limit.projects.includes(name));
function denied():never { throw new SessionConnectorError('denied'); }

/** Settings are always supplied by the deployment. Never accept client-supplied endpoints or credentials. */
export class HostedEnvironments {
  private readonly catalog = new Map<string,Map<string,Entry>>();
  constructor(private readonly db:Database, input:unknown, issuer:string) {
    try {
      if (!exact(input,['connectors']) || !Array.isArray((input as any).connectors)) throw Error();
      const assignments = new Map<string,string>();
      for (const item of (input as any).connectors) {
        const {issuer:assigned,subject,...config}=structuredClone(item);
        if (assigned!==issuer || typeof subject!=='string' || !subject.trim() || subject.length>200 ||
            /[\x00-\x1f\x7f]/.test(subject) || !['http-environment','aoe-environment'].includes(config.driver) ||
            config.name==='copilot') throw Error();
        const capabilities = connectorsFromSettings({connectors:[config]}).get(config.name)?.capabilities;
        if (!capabilities) throw Error();
        const key = ownerKey({issuer,subject});
        const entries = this.catalog.get(key) ?? new Map<string,Entry>();
        if (entries.has(config.name)) throw Error();
        // One environment credential or local daemon profile cannot represent unrelated accounts.
        const resource = JSON.stringify(config.driver==='http-environment' ? ['http',config.token] : ['aoe',config.socketPath,config.profile]);
        if (assignments.has(resource) && assignments.get(resource)!==key) throw Error();
        assignments.set(resource,key);
        const hash = createHash('sha256').update(JSON.stringify(config)).digest('hex');
        entries.set(config.name,{config,capabilities,hash,revision:randomUUID()});
        this.catalog.set(key,entries);
      }
    } catch { throw new SessionConnectorError('invalid-config'); }
  }
  static load(db:Database,file:string|undefined,issuer:string) {
    if (file===undefined) return undefined;
    try { return new HostedEnvironments(db,readPrivateConfig(file),issuer); }
    catch { throw new SessionConnectorError('invalid-config'); }
  }
  available(owner:HostedOwner) { return this.catalog.has(ownerKey(owner)); }
  private entry(owner:HostedOwner, name:string) {
    const entry = this.catalog.get(ownerKey(owner))?.get(name);
    if (!entry) throw new NotFoundException();
    return entry;
  }
  async list(owner:HostedOwner) {
    const entries = this.catalog.get(ownerKey(owner));
    if (!entries) return [];
    const {rows}=await this.db.query(`SELECT name,version,catalog_hash,permissions FROM identity.hosted_environment_grants
      WHERE issuer=$1 AND subject=$2`,[owner.issuer,owner.subject]);
    const grants=new Map(rows.map(row=>[row.name,row]));
    return Array.from(entries,([name,{config,capabilities,hash,revision}])=>{
      const row=grants.get(name);
      const grant:Grant|null=row?.catalog_hash===hash && validGrant(row.permissions,capabilities) ? row.permissions : null;
      const {canProvision,projects}=capabilities;
      return {name,driver:config.driver as string,projects,canProvision,revision,
        version:(row?.version??noGrant) as string,grant};
    });
  }
  async change(owner:HostedOwner,name:string,body:any,action:'approve'|'revoke') {
    const entry=this.entry(owner,name);
    const fields=['revision','version'];
    let grant:Grant|null=null;
    if (action==='approve') {
      fields.push('projects','canProvision');
      if (!validGrant(body,entry.capabilities)) throw new ForbiddenException();
      grant={projects:body.projects,canProvision:true};
    }
    if (!exact(body,fields) || typeof body.version!=='string' || !/^[a-f0-9-]{36}$/.test(body.version)) throw new BadRequestException();
    if (entry.revision!==body.revision || (action==='revoke' && body.version===noGrant)) throw new ConflictException();
    const args=[owner.issuer,owner.subject,name,entry.hash,grant && JSON.stringify(grant)];
    // Keep tombstones. A stale approval cannot recreate a revoked grant, even on another server process.
    const {rows}=body.version===noGrant ?
      await this.db.query(`INSERT INTO identity.hosted_environment_grants(issuer,subject,name,catalog_hash,permissions)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING version`,args) :
      await this.db.query(`UPDATE identity.hosted_environment_grants SET catalog_hash=$4, permissions=$5,version=gen_random_uuid(),changed_at=now()
        WHERE issuer=$1 AND subject=$2 AND name=$3 AND version::text=$6 RETURNING version`,[...args,body.version]);
    if (!rows.length) throw new ConflictException();
    entry.active?.stop.abort();
    entry.active=undefined;
  }

  async connectors(owner:HostedOwner):Promise<ReadonlyMap<string,SessionConnector>> {
    const result=new Map<string,SessionConnector>();
    for (const {name,version,grant} of await this.list(owner)) {
      if (!grant) continue;
      const entry=this.entry(owner,name);
      if (entry.active?.version!==version) {
        const stop=new AbortController();
        const connector=this.scoped({...owner},entry,grant,version,stop.signal);
        versions.set(connector,version);
        entry.active={version,connector,stop};
      }
      result.set(name,entry.active.connector);
    }
    return result;
  }

  async provision(owner:HostedOwner,key:string,body:any) {
    const entry=this.entry(owner,key);
    if (!exact(body,['revision','version','project','name','idempotencyKey']) ||
        typeof body.name!=='string' || body.name.length>32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.name) ||
        typeof body.idempotencyKey!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(body.idempotencyKey)) {
      throw new BadRequestException();
    }
    const {revision,version,project,name,idempotencyKey}=body;
    const connector=(await this.connectors(owner)).get(key);
    if (!connector?.provisionSession || !connector.capabilities?.projects.includes(project)) throw new ForbiddenException();
    if (revision!==entry.revision || version!==environmentVersion(connector)) throw new ConflictException();
    const params=[owner.issuer,owner.subject,key,idempotencyKey];
    const hash=createHash('sha256').update(JSON.stringify([project,name])).digest('hex');
    // Reserve before dispatch. Never repeat a create after a lost or ambiguous response.
    const {rows}=await this.db.query(`INSERT INTO identity.hosted_provision_requests
      (issuer,subject,name,request_key,version,request_hash) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT DO NOTHING RETURNING version`,[...params,version,hash]);
    if (!rows.length) {
      const previous=await this.db.query(`SELECT version,request_hash,accepted FROM identity.hosted_provision_requests
        WHERE issuer=$1 AND subject=$2 AND name=$3 AND request_key=$4`,params);
      const prior=previous.rows[0];
      if (prior?.version===version && prior.request_hash===hash && prior.accepted) return;
      throw new ConflictException();
    }
    try {
      await connector.provisionSession({name,project,idempotencyKey});
      await this.db.query(`UPDATE identity.hosted_provision_requests SET accepted=true
        WHERE issuer=$1 AND subject=$2 AND name=$3 AND request_key=$4`,params);
    } catch { throw new ServiceUnavailableException(); }
  }

  private scoped(owner:HostedOwner,entry:Entry,grant:Grant,version:string,signal:AbortSignal):SessionConnector {
    const {config,hash}=entry;
    const projects=config.projects.filter((project:any)=>grant.projects.includes(typeof project==='string'?project:project.name));
    const restricted={...config,projects,allowProvision:true};
    const backend=connectorsFromSettings({connectors:[restricted]}).get(config.name)!;
    const check=async()=>{
      if (signal.aborted) denied();
      const {rows}=await this.db.query(`SELECT 1 FROM identity.hosted_environment_grants
        WHERE issuer=$1 AND subject=$2 AND name=$3 AND version=$4 AND catalog_hash=$5 AND permissions IS NOT NULL`,
        [owner.issuer,owner.subject,config.name,version,hash]);
      if (!rows.length || signal.aborted) denied();
    };
    const guarded=async<T>(caller:AbortSignal|undefined, work:(options:{signal:AbortSignal})=>Promise<T>)=>{
      await check();
      const result=await work({signal:caller?AbortSignal.any([signal,caller]):signal});
      await check();
      return result;
    };
    return {
      capabilities:backend.capabilities,
      listSessions:async()=>[],
      inspectProgress:async()=>denied(),
      sendFollowUp:async()=>denied(),
      provisionSession:(request,options)=>guarded(options?.signal,opts=>backend.provisionSession!(request,opts)),
    };
  }
}

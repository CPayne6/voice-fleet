import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
type Database = {query(sql:string,params?:any[]):Promise<{rows:any[]}>};
export type PairedKind = 'started'|'progress'|'completed'|'failed'|'blocked';
export type PairedResult = 'edit_checked_js'|'edit_checked'|'edit_unavailable';
export type PairedEvent = {sequence:string; pairingId:string; alias:string; kind:PairedKind; result?:PairedResult};
const hash = (proof:string) => createHash('sha256').update('proof\0'+proof,'utf8').digest('hex');
export class PairedEvents {
  constructor(private readonly db:Database, private readonly issuer:string, private readonly subject:string) {
    if (!issuer?.trim() || !subject?.trim()) throw Error('Owner identity required');
  }
  async record(pairingId:string,proof:string,input:{sessionId:string;generation:string;id:string;kind:PairedKind;occurredAt:string}): Promise<boolean> {
    if (!/^[a-f0-9-]{36}$/i.test(pairingId) || !/^[A-Za-z0-9_-]{43}$/.test(proof) || !input ||
      typeof input.sessionId !== 'string' || typeof input.generation !== 'string' ||
      typeof input.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.id) ||
      !['started','progress','completed','failed','blocked'].includes(input.kind) ||
      typeof input.occurredAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(input.occurredAt) || !Number.isFinite(Date.parse(input.occurredAt))) throw new ConflictException('Invalid event');
    const {rows}=await this.db.query(`WITH authorized AS (
      SELECT id FROM identity.pairings WHERE id=$1 AND proof_hash=$2 AND session_id=$3 AND generation=$4 AND status='claimed' AND issuer=$8 AND subject=$9 FOR UPDATE
    ), rate AS (
      INSERT INTO identity.paired_event_limits(pairing_id,window_start,attempts)
      SELECT id,now(),1 FROM authorized ON CONFLICT (pairing_id) DO UPDATE SET
      attempts=CASE WHEN identity.paired_event_limits.window_start <= now()-interval '1 minute' THEN 1 ELSE identity.paired_event_limits.attempts+1 END,
      window_start=CASE WHEN identity.paired_event_limits.window_start <= now()-interval '1 minute' THEN now() ELSE identity.paired_event_limits.window_start END
      RETURNING attempts
    ), inserted AS (
      INSERT INTO identity.paired_events(pairing_id,event_id,kind,occurred_at)
      SELECT id,$5,$6,$7::timestamptz FROM authorized WHERE (SELECT attempts FROM rate) <= 60 AND $7::timestamptz >= now()-interval '5 minutes' AND $7::timestamptz <= now()+interval '30 seconds'
      ON CONFLICT (pairing_id,event_id) DO NOTHING RETURNING sequence
    ) SELECT (SELECT count(*) FROM authorized) AS authorized,(SELECT count(*) FROM inserted) AS inserted,
      ($7::timestamptz >= now()-interval '5 minutes' AND $7::timestamptz <= now()+interval '30 seconds') AS timely, (SELECT attempts FROM rate) AS attempts`,
      [pairingId,hash(proof),input.sessionId,input.generation,input.id,input.kind,input.occurredAt,this.issuer,this.subject]);
    if (!Number(rows[0].authorized) || !rows[0].timely || Number(rows[0].attempts)>60) throw new ConflictException('Event unavailable');
    return Number(rows[0].inserted)>0;
  }
  async pending():Promise<PairedEvent[]> {
    await this.db.query("DELETE FROM identity.paired_events e USING identity.pairings p WHERE e.pairing_id=p.id AND p.issuer=$1 AND p.subject=$2 AND e.created_at < now()-interval '48 hours'",[this.issuer,this.subject]);
    const {rows}=await this.db.query(`SELECT e.sequence,e.pairing_id,p.display_name,e.kind FROM identity.paired_events e
      JOIN identity.pairings p ON p.id=e.pairing_id WHERE e.delivered_at IS NULL AND e.created_at >= now()-interval '24 hours' AND p.status='claimed' AND p.issuer=$1 AND p.subject=$2
      AND 1=(SELECT count(*) FROM identity.pairings x WHERE x.issuer=p.issuer AND x.subject=p.subject AND x.status='claimed' AND x.display_name=p.display_name)
      ORDER BY e.sequence LIMIT 100`,[this.issuer,this.subject]);
    return rows.map(row=>({sequence:String(row.sequence),pairingId:row.pairing_id,alias:row.display_name,kind:row.kind}));
  }
  async release(event:PairedEvent):Promise<void> {
    await this.db.query(`UPDATE identity.paired_events e SET delivered_at=NULL FROM identity.pairings p
      WHERE e.sequence=$1 AND e.pairing_id=$2 AND p.id=e.pairing_id AND p.issuer=$3 AND p.subject=$4`,[event.sequence,event.pairingId,this.issuer,this.subject]);
  }
  async markDelivered(event:PairedEvent):Promise<boolean> {
    const {rows}=await this.db.query(`UPDATE identity.paired_events e SET delivered_at=now() FROM identity.pairings p
      WHERE e.sequence=$1 AND e.pairing_id=$2 AND e.delivered_at IS NULL AND e.created_at >= now()-interval '24 hours'
      AND p.id=e.pairing_id AND p.status='claimed' AND p.display_name=$3 AND p.issuer=$4 AND p.subject=$5
      AND 1=(SELECT count(*) FROM identity.pairings x WHERE x.issuer=p.issuer AND x.subject=p.subject AND x.status='claimed' AND x.display_name=p.display_name)
      RETURNING e.sequence`,[event.sequence,event.pairingId,event.alias,this.issuer,this.subject]);
    return rows.length>0;
  }
}

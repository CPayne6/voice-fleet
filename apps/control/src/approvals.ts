import { ConflictException, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { orm } from './orm';
import { jobs, approvals } from './schema';

export interface Approval { id: string; jobId: string; operation: string; expiresAt: string; decision: 'approved' | 'denied' | null }
type Database = { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };
function approval(row: any): Approval {
  return { id: row.id, jobId: row.job_id, operation: row.operation, expiresAt: new Date(row.expires_at).toISOString(), decision: row.decision };
}
export class ApprovalStore {
  constructor(private readonly db: Database) {}
  async sample(): Promise<Approval> {
    const result = await this.db.query(`WITH job AS (
      INSERT INTO operations.jobs(request_id, goal, status)
      VALUES (gen_random_uuid()::text, 'Sample: run a temporary file check', 'waiting') RETURNING id
    ), inserted AS (
      INSERT INTO operations.approvals(job_id, operation, expires_at)
      SELECT id, 'Run an isolated temporary file check', now() + interval '15 minutes' FROM job RETURNING *
    ), event AS (
      INSERT INTO operations.events(job_id, kind, payload)
      SELECT job_id, 'approval', jsonb_build_object('approvalId', id, 'operation', operation) FROM inserted
    ) SELECT * FROM inserted`);
    return approval(result.rows[0]);
  }
  async request(jobId: string, operation: string, ttlSeconds: number): Promise<Approval> {
    if (!operation.trim() || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) throw new RangeError('Invalid approval request');
    const result = await this.db.query(`WITH updated AS (
      UPDATE operations.jobs SET status = 'waiting' WHERE id = $1 AND status = 'queued' RETURNING id
    ), inserted AS (
      INSERT INTO operations.approvals(job_id, operation, expires_at)
      SELECT id, $2, now() + $3 * interval '1 second' FROM updated RETURNING *
    ), event AS (
      INSERT INTO operations.events(job_id, kind, payload)
      SELECT job_id, 'approval', jsonb_build_object('approvalId', id, 'operation', operation) FROM inserted
    ) SELECT * FROM inserted`, [jobId, operation, ttlSeconds]);
    if (result.rows.length) return approval(result.rows[0]);
    const existing = await orm(this.db).select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (!existing.length) throw new NotFoundException('Job not found');
    throw new ConflictException('Only queued jobs can request approval');
  }
  async pending(): Promise<Approval[]> {
    const result = await this.db.query("SELECT a.* FROM operations.approvals a JOIN operations.jobs j ON j.id = a.job_id WHERE a.decision IS NULL AND a.expires_at > now() AND j.status = 'waiting' ORDER BY a.expires_at, a.id");
    return result.rows.map(approval);
  }
  async decide(id: string, decision: 'approved' | 'denied'): Promise<Approval> {
    if (decision !== 'approved' && decision !== 'denied') throw new RangeError('Invalid decision');
    const result = await this.db.query(`WITH locked AS (
      SELECT a.id FROM operations.approvals a JOIN operations.jobs j ON j.id = a.job_id
      WHERE a.id = $1 AND a.decision IS NULL AND a.expires_at > now() AND j.status = 'waiting'
      FOR UPDATE OF a, j
    ), decided AS (
      UPDATE operations.approvals SET decision = $2, decided_at = now() WHERE id IN (SELECT id FROM locked) AND decision IS NULL AND expires_at > now() RETURNING *
    ), updated AS (
      UPDATE operations.jobs SET status = CASE WHEN $2 = 'approved' THEN 'queued' ELSE 'cancelled' END
      WHERE id IN (SELECT job_id FROM decided) AND status = 'waiting' RETURNING id
    ), event AS (
      INSERT INTO operations.events(job_id, kind, payload)
      SELECT job_id, $2, jsonb_build_object('approvalId', id) FROM decided
    ) SELECT * FROM decided`, [id, decision]);
    if (result.rows.length) return approval(result.rows[0]);
    const existing = await orm(this.db).select({ id: approvals.id }).from(approvals).where(eq(approvals.id, id)).limit(1);
    if (!existing.length) throw new NotFoundException('Approval not found');
    throw new ConflictException('Approval is no longer pending');
  }
  async failExpired(): Promise<number> {
    const result = await this.db.query(`WITH expired AS (
      SELECT a.id, a.job_id FROM operations.approvals a JOIN operations.jobs j ON j.id = a.job_id
      WHERE a.decision IS NULL AND a.expires_at <= now() AND j.status = 'waiting' FOR UPDATE OF a, j
    ), updated AS (
      UPDATE operations.jobs SET status = 'cancelled' WHERE id IN (SELECT job_id FROM expired) AND status = 'waiting' RETURNING id
    ), event AS (
      INSERT INTO operations.events(job_id, kind, payload)
      SELECT e.job_id, 'approval_expired', jsonb_build_object('approvalId', e.id) FROM expired e JOIN updated u ON u.id = e.job_id
    ) SELECT count(*)::integer AS count FROM updated`);
    return Number(result.rows[0].count);
  }
}



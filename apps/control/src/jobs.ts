import { ConflictException, NotFoundException } from '@nestjs/common';
import { asc, desc, eq } from 'drizzle-orm';
import type { Provider } from './runner';
import { orm } from './orm';
import { jobs, events } from './schema';

export interface Job { taskNumber: number; id: string; goal: string; status: string; createdAt: string; project: string | null; agentProvider?: Provider | null }
export interface WorkerEvidence { provider: 'fixture' | 'claude' | 'codex'; elapsedMs: number; checks: string[]; changes: 'discarded' | 'retained' | 'none'; outcome: 'completed' | 'failed' }
export interface JobEvent { sequence: string; kind: string; createdAt: string; detail?: string; evidence?: WorkerEvidence }
type Database = { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };

function job(row: any): Job {
  return { taskNumber: row.task_number, id: row.id, goal: row.goal, status: row.status, project: row.project ?? null, agentProvider: row.agent_provider ?? null, createdAt: new Date(row.created_at).toISOString() };
}

// This is an intent safeguard, not an authorization or execution security boundary.
function destructiveIntent(text: string): string | null {
  if (/\b(?:force[\s-]*push|push\s+(?:--force(?:-with-lease)?|-f)\b|push\b[^\n]{0,80}--force)/i.test(text)) return 'Force-push repository changes';
  if (/\b(?:delete|remove|destroy|erase)\b[^\n]{0,80}\b(?:repository|repositories|repo)\b/i.test(text)) return 'Delete a repository';
  if (/\b(?:drop|delete|destroy|erase)\b[^\n]{0,80}\b(?:database|db)\b/i.test(text)) return 'Delete or drop a database';
  return null;
}

export class JobStore {
  constructor(private readonly db: Database) {}

  async runners(): Promise<{provider:'fixture'|'claude'|'codex';slots:number}[]> {
    const result = await this.db.query(`SELECT provider, sum(slots)::int AS slots
      FROM operations.runners WHERE seen_at > now() - interval '30 seconds'
      GROUP BY provider ORDER BY provider`);
    return result.rows;
  }

  async list(): Promise<Job[]> {
    const rows = await orm(this.db).select({ id: jobs.id, goal: jobs.goal, status: jobs.status, createdAt: jobs.createdAt, project: jobs.project, agentProvider: jobs.agentProvider, taskNumber: jobs.taskNumber }).from(jobs).orderBy(desc(jobs.createdAt), desc(jobs.id));
    return rows.map(row => ({ ...row, createdAt: new Date(row.createdAt).toISOString() }));
  }

  async create(requestId: string, goal: string, project?: string): Promise<Job> {
    const operation = destructiveIntent(goal);
    const result = await this.db.query(`
      WITH inserted AS (
        INSERT INTO operations.jobs(request_id, goal, project, status) VALUES ($1, $2, $3, CASE WHEN $4::text IS NULL THEN 'queued' ELSE 'waiting' END)
        ON CONFLICT (request_id) DO NOTHING
        RETURNING id, goal, status, created_at, project, agent_provider, task_number
      ), approval AS (
        INSERT INTO operations.approvals(job_id, operation, expires_at)
        SELECT id, $4::text, now() + interval '15 minutes' FROM inserted WHERE $4::text IS NOT NULL RETURNING *
      ), event AS (
        INSERT INTO operations.events(job_id, kind, payload)
        SELECT id, 'queued', '{}'::jsonb FROM inserted WHERE $4::text IS NULL
        UNION ALL SELECT job_id, 'approval', jsonb_build_object('approvalId', id, 'operation', operation) FROM approval
      )
      SELECT * FROM inserted`, [requestId, goal, project ?? null, operation]);
    if (result.rows.length) return job(result.rows[0]);
    const existing = await this.db.query('SELECT id, goal, status, created_at, project, agent_provider, task_number FROM operations.jobs WHERE request_id = $1', [requestId]);
    if (!existing.rows.length || existing.rows[0].goal !== goal || existing.rows[0].project !== (project ?? null)) throw new ConflictException('Conflicting request ID');
    return job(existing.rows[0]);
  }

  async cancel(id: string): Promise<Job> {
    const result = await this.db.query(`
      WITH updated AS (
        UPDATE operations.jobs SET status = 'cancelled' WHERE id = $1 AND status = 'queued'
        RETURNING id, goal, status, created_at, project, agent_provider, task_number
      ), event AS (
        INSERT INTO operations.events(job_id, kind)
        SELECT id, 'cancelled' FROM updated
      )
      SELECT * FROM updated`, [id]);
    if (result.rows.length) return job(result.rows[0]);
    const existing = await this.db.query('SELECT id FROM operations.jobs WHERE id = $1', [id]);
    if (!existing.rows.length) throw new NotFoundException('Job not found');
    throw new ConflictException('Only queued jobs can be cancelled');
  }

  async claim(leaseSeconds: number, provider: Provider): Promise<(Job & { leaseId: string }) | null> {
    if (!Number.isFinite(leaseSeconds) || leaseSeconds <= 0) throw new RangeError('Lease duration must be positive');
    const result = await this.db.query(`
      WITH candidate AS (
        SELECT id FROM operations.jobs WHERE status = 'queued'
        ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1
      ), updated AS (
        UPDATE operations.jobs SET status = 'running', agent_provider = $2, lease_id = gen_random_uuid(),
          lease_expires_at = now() + $1 * interval '1 second'
        WHERE id IN (SELECT id FROM candidate)
        RETURNING id, goal, status, created_at, project, agent_provider, task_number, lease_id
      ), event AS (
        INSERT INTO operations.events(job_id, kind) SELECT id, 'running' FROM updated
      ) SELECT * FROM updated`, [leaseSeconds, provider]);
    return result.rows.length ? { ...job(result.rows[0]), leaseId: result.rows[0].lease_id } : null;
  }

  async steer(id: string, requestId: string, message: string): Promise<void> {
    if (!requestId.trim() || !message.trim()) throw new RangeError('Instruction and request ID are required');
    if (destructiveIntent(message)) throw new ConflictException('This instruction requires a new approval-gated job');
    const result = await this.db.query(`WITH locked AS (
      SELECT id FROM operations.jobs WHERE id = $1 FOR UPDATE
    ), existing AS (
      SELECT payload FROM operations.events WHERE job_id IN (SELECT id FROM locked) AND kind = 'instruction' AND payload->>'requestId' = $2
    ), updated AS (
      UPDATE operations.jobs SET instruction_sequence = instruction_sequence + 1
      WHERE id IN (SELECT id FROM locked) AND status IN ('queued', 'running') AND NOT EXISTS (SELECT 1 FROM existing)
      RETURNING id, instruction_sequence
    ), inserted AS (
      INSERT INTO operations.events(job_id, kind, payload)
      SELECT id, 'instruction', jsonb_build_object('requestId', $2::text, 'message', $3::text, 'instructionSequence', instruction_sequence::text) FROM updated
      RETURNING sequence
    ) SELECT (SELECT count(*) FROM inserted) AS inserted, (SELECT payload->>'message' FROM existing) AS prior`, [id, requestId, message]);
    if (Number(result.rows[0].inserted) || result.rows[0].prior === message) return;
    throw new ConflictException('Instruction request is stale or conflicts');
  }

  async instructions(id: string, after: string): Promise<Array<{ sequence: string; message: string }>> {
    if (!/^\d+$/.test(after)) throw new RangeError('Invalid instruction cursor');
    const result = await this.db.query(`SELECT payload->>'instructionSequence' AS sequence, payload->>'message' AS message
      FROM operations.events WHERE job_id = $1 AND kind = 'instruction' AND (payload->>'instructionSequence')::bigint > $2::bigint
      ORDER BY (payload->>'instructionSequence')::bigint`, [id, after]);
    return result.rows.map(row => ({ sequence: row.sequence, message: row.message }));
  }
  async finish(id: string, leaseId: string, status: 'completed' | 'failed', detail: string, evidence?: WorkerEvidence, through?: string): Promise<boolean> {
    if (status !== 'completed' && status !== 'failed') throw new RangeError('Invalid completion status');
    const result = await this.db.query(`
      WITH updated AS (
        UPDATE operations.jobs SET status = $3, lease_id = NULL, lease_expires_at = NULL
        WHERE id = $1 AND lease_id = $2 AND status = 'running' AND lease_expires_at > now()
          AND ($6::bigint IS NULL OR instruction_sequence <= $6::bigint)
        RETURNING id
      ), event AS (
        INSERT INTO operations.events(job_id, kind, payload)
        SELECT id, $3, jsonb_build_object('detail', $4::text) || CASE WHEN $5::jsonb IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('evidence', $5::jsonb) END FROM updated
      ) SELECT id FROM updated`, [id, leaseId, status, detail, evidence === undefined ? null : JSON.stringify(evidence), through ?? null]);
    return result.rows.length > 0;
  }

  async recordPublication(id:string, url?:string) {
    await this.db.query("INSERT INTO operations.events(job_id,kind,payload) SELECT id,$2,jsonb_build_object('detail',$3::text) FROM operations.jobs WHERE id=$1 AND status='completed'",
      [id,url?'draft_opened':'draft_failed',url ?? 'Draft not confirmed. The saved patch remains available.']);
  }

  async failExpired(): Promise<number> {
    const result = await this.db.query(`
      WITH updated AS (
        UPDATE operations.jobs SET status = 'failed', lease_id = NULL, lease_expires_at = NULL
        WHERE status = 'running' AND lease_expires_at <= now() RETURNING id
      ), event AS (
        INSERT INTO operations.events(job_id, kind, payload)
        SELECT id, 'failed', jsonb_build_object('detail', 'Lease expired') FROM updated
      ) SELECT count(*)::integer AS count FROM updated`);
    return Number(result.rows[0].count);
  }

  async history(id: string): Promise<JobEvent[]> {
    const existing = await orm(this.db).select({ id: jobs.id }).from(jobs).where(eq(jobs.id, id));
    if (!existing.length) throw new NotFoundException('Job not found');
    const rows = await orm(this.db).select({ sequence: events.sequence, kind: events.kind, createdAt: events.createdAt, payload: events.payload }).from(events).where(eq(events.jobId, id)).orderBy(asc(events.sequence));
    return rows.map(row => {
      const payload = row.payload as { detail?: string | null; evidence?: WorkerEvidence | null };
      return { sequence: String(row.sequence), kind: row.kind, createdAt: new Date(row.createdAt).toISOString(), ...(payload?.detail != null ? { detail: payload.detail } : {}), ...(payload?.evidence != null ? { evidence: payload.evidence } : {}) };
    });
  }
}


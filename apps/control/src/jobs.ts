import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { asc, desc, eq } from 'drizzle-orm';
import type { Provider } from './runner';
import { orm } from './orm';
import { jobs, events, sessions } from './schema';

export interface Job {
  taskNumber: number;
  id: string;
  goal: string;
  status: string;
  createdAt: string;
  project: string | null;
  agentProvider?: Provider | null;
  sessionNumber?: number;
  sessionName?: string;
}
export interface Session {
  id: string;
  sessionNumber: number;
  name: string;
  project: string | null;
  parentSessionId: string | null;
  taskNumber: number;
  status: string;
}
export interface WorkerEvidence { provider: 'fixture' | 'claude' | 'codex'; elapsedMs: number; checks: string[]; changes: 'discarded' | 'retained' | 'none'; outcome: 'completed' | 'failed' }
export interface JobEvent { sequence: string; kind: string; createdAt: string; detail?: string; evidence?: WorkerEvidence }
type Database = { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };

function job(row: any): Job {
  return {
    taskNumber: row.task_number, id: row.id, goal: row.goal, status: row.status,
    project: row.project ?? null, agentProvider: row.agent_provider ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    ...(row.session_number == null ? {} : { sessionNumber: row.session_number, sessionName: row.session_name }),
  };
}

function constraint(error: unknown) {
  return error instanceof Error && 'constraint' in error ? error.constraint : undefined;
}

// This is an intent safeguard, not an authorization or execution security boundary.
export function destructiveIntent(text: string): string | null {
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
    const rows = await orm(this.db).select({
      id: jobs.id, goal: jobs.goal, status: jobs.status, createdAt: jobs.createdAt,
      project: jobs.project, agentProvider: jobs.agentProvider, taskNumber: jobs.taskNumber,
      sessionNumber: sessions.sessionNumber, sessionName: sessions.name,
    }).from(jobs).leftJoin(sessions, eq(jobs.sessionId, sessions.id)).orderBy(desc(jobs.createdAt), desc(jobs.id));
    return rows.map(({ sessionNumber, sessionName, ...row }) => ({
      ...row, createdAt: new Date(row.createdAt).toISOString(),
      ...(sessionNumber == null || sessionName == null ? {} : { sessionNumber, sessionName }),
    }));
  }

  async listSessions(): Promise<Session[]> {
    const result = await this.db.query(`
      SELECT s.id, s.session_number AS "sessionNumber", s.name, s.project,
        s.parent_session_id AS "parentSessionId", latest.task_number AS "taskNumber", latest.status
      FROM operations.sessions s
      JOIN LATERAL (
        SELECT j.task_number, j.status FROM operations.jobs j
        WHERE j.session_id = s.id ORDER BY j.task_number DESC LIMIT 1
      ) latest ON true
      ORDER BY s.session_number DESC`);
    return result.rows;
  }

  async create(requestId: string, goal: string, project?: string): Promise<Job> {
    return this.insertJob(requestId, goal, project ?? null, null, null);
  }

  async createSession(requestId: string, name: string, goal: string, project?: string, parentSessionId?: string): Promise<Job> {
    if (name.length > 32 || name.trim() !== name || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)) {
      throw new BadRequestException('Use a lowercase session name of up to 32 letters, digits or hyphens');
    }
    if (parentSessionId !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(parentSessionId)) {
      throw new BadRequestException('Invalid parent session ID');
    }
    return this.insertJob(requestId, goal, project ?? null, name, parentSessionId?.toLowerCase() ?? null);
  }

  private async insertJob(requestId: string, goal: string, project: string | null, name: string | null, parentSessionId: string | null): Promise<Job> {
    const operation = destructiveIntent(goal);
    try {
      const result = await this.db.query(`
        WITH named AS (
          INSERT INTO operations.sessions(name, project, parent_session_id)
          SELECT $5::text, $3::text, $6::uuid WHERE $5::text IS NOT NULL
          RETURNING id, session_number, name
        ), inserted AS (
          INSERT INTO operations.jobs(request_id, goal, project, status, session_id)
          VALUES ($1, $2, $3, CASE WHEN $4::text IS NULL THEN 'queued' ELSE 'waiting' END, (SELECT id FROM named))
          RETURNING id, goal, status, created_at, project, agent_provider, task_number, session_id
        ), approval AS (
          INSERT INTO operations.approvals(job_id, operation, expires_at)
          SELECT id, $4::text, now() + interval '15 minutes' FROM inserted WHERE $4::text IS NOT NULL RETURNING *
        ), event AS (
          INSERT INTO operations.events(job_id, kind, payload)
          SELECT id, 'queued', '{}'::jsonb FROM inserted WHERE $4::text IS NULL
          UNION ALL SELECT job_id, 'approval', jsonb_build_object('approvalId', id, 'operation', operation) FROM approval
        )
        SELECT j.*, s.session_number, s.name AS session_name FROM inserted j LEFT JOIN named s ON s.id = j.session_id`,
      [requestId, goal, project, operation, name, parentSessionId]);
      return job(result.rows[0]);
    } catch (error) {
      const key = constraint(error);
      if (key === 'sessions_parent_session_id_fkey') throw new NotFoundException('Parent session not found');
      if (key !== 'jobs_request_id_key' && key !== 'sessions_name_key' && key !== 'fleet_saved_session_limit') throw error;
      // After the failed statement rolls back, a fresh snapshot can see the
      // submission that won a concurrent unique-constraint race.
      const { rows: [existing] } = await this.db.query(`
        SELECT j.*, s.session_number, s.name AS session_name, s.parent_session_id
        FROM operations.jobs j LEFT JOIN operations.sessions s ON s.id = j.session_id WHERE j.request_id = $1`, [requestId]);
      if (existing) {
        if (existing.goal === goal && existing.project === project && existing.session_name === name &&
            existing.parent_session_id === parentSessionId) return job(existing);
        throw new ConflictException('Conflicting request ID');
      }
      throw new ConflictException(key === 'fleet_saved_session_limit' ? 'Saved session limit reached' : 'Session name is already in use');
    }
  }

  async cancel(id: string): Promise<Job> {
    const result = await this.db.query(`
      WITH updated AS (
        UPDATE operations.jobs SET status = 'cancelled' WHERE id = $1 AND status = 'queued'
        RETURNING id, goal, status, created_at, project, agent_provider, task_number, session_id
      ), event AS (
        INSERT INTO operations.events(job_id, kind)
        SELECT id, 'cancelled' FROM updated
      )
      SELECT j.*, s.session_number, s.name AS session_name
      FROM updated j LEFT JOIN operations.sessions s ON s.id = j.session_id`, [id]);
    if (result.rows.length) return job(result.rows[0]);
    const existing = await this.db.query('SELECT id FROM operations.jobs WHERE id = $1', [id]);
    if (!existing.rows.length) throw new NotFoundException('Job not found');
    throw new ConflictException('Only queued jobs can be cancelled');
  }

  async claim(leaseSeconds: number, provider: Provider): Promise<(Job & { leaseId: string }) | null> {
    if (!Number.isFinite(leaseSeconds) || leaseSeconds <= 0) throw new RangeError('Lease duration must be positive');
    try {
      const { rows: [claimed] } = await this.db.query(`
        WITH candidate AS (
          SELECT id FROM operations.jobs WHERE status = 'queued'
          AND (SELECT running_jobs < 10 FROM operations.session_limits WHERE singleton)
          ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1
        ), updated AS (
          UPDATE operations.jobs SET status = 'running', agent_provider = $2, lease_id = gen_random_uuid(),
            lease_expires_at = now() + $1 * interval '1 second'
          WHERE id IN (SELECT id FROM candidate)
          RETURNING id, goal, status, created_at, project, agent_provider, task_number, lease_id, session_id
        ), event AS (
          INSERT INTO operations.events(job_id, kind) SELECT id, 'running' FROM updated
        ) SELECT j.*, s.session_number, s.name AS session_name
          FROM updated j LEFT JOIN operations.sessions s ON s.id = j.session_id`, [leaseSeconds, provider]);
      return claimed ? { ...job(claimed), leaseId: claimed.lease_id } : null;
    } catch (error) {
      if (constraint(error) === 'fleet_running_job_limit') return null;
      throw error;
    }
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
  async recordTurnEvents(id:string, leaseId:string, labels:ReadonlyArray<string>): Promise<number> {
    if (!Array.isArray(labels) || labels.length > 20 || labels.some(label => !['started','progress','completed','failed','blocked'].includes(label))) throw new Error('Invalid worker event labels');
    if (!labels.length) return 0;
    const {rows}=await this.db.query(`WITH active AS (
      SELECT id FROM operations.jobs WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_expires_at > now() FOR UPDATE
    ), inserted AS (
      INSERT INTO operations.events(job_id,kind,payload)
      SELECT active.id,'worker_progress',jsonb_build_object('stage', item.value)
      FROM active CROSS JOIN jsonb_array_elements_text($3::jsonb) WITH ORDINALITY AS item(value,ord) ORDER BY item.ord
      RETURNING sequence
    ) SELECT count(*)::integer AS count FROM inserted`,[id,leaseId,JSON.stringify(labels)]);
    return Number(rows[0].count);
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

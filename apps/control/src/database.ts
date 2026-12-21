const migrations = [`
  CREATE SCHEMA IF NOT EXISTS identity;
  CREATE SCHEMA IF NOT EXISTS operations;
  CREATE SCHEMA IF NOT EXISTS conversations;
  CREATE TABLE operations.jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id text UNIQUE NOT NULL,
    goal text NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN
      ('queued','running','waiting','verifying','publishing','completed','failed','cancelled')),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX jobs_queue ON operations.jobs(status, created_at);
  CREATE TABLE operations.events (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_id uuid NOT NULL REFERENCES operations.jobs(id),
    kind text NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX events_job ON operations.events(job_id, sequence);
  CREATE TABLE operations.approvals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid NOT NULL REFERENCES operations.jobs(id),
    operation text NOT NULL,
    expires_at timestamptz NOT NULL,
    decision text CHECK (decision IN ('approved','denied')),
    decided_at timestamptz,
    CHECK ((decision IS NULL) = (decided_at IS NULL))
  );
  CREATE INDEX approvals_job ON operations.approvals(job_id);
`, `
  ALTER TABLE operations.jobs ADD COLUMN lease_id uuid;
  ALTER TABLE operations.jobs ADD COLUMN lease_expires_at timestamptz;
  ALTER TABLE operations.jobs ADD CONSTRAINT jobs_lease_pair CHECK ((lease_id IS NULL) = (lease_expires_at IS NULL));
  CREATE INDEX jobs_expired_leases ON operations.jobs(lease_expires_at) WHERE status = 'running';
`, `
  ALTER TABLE operations.jobs ADD COLUMN project text;
`, `
  ALTER TABLE operations.jobs ADD COLUMN instruction_sequence bigint NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX events_instruction_request ON operations.events(job_id, (payload->>'requestId')) WHERE kind = 'instruction';
`, `
  ALTER TABLE operations.jobs ADD COLUMN task_number integer GENERATED ALWAYS AS IDENTITY;
  ALTER TABLE operations.jobs ADD CONSTRAINT jobs_task_number_unique UNIQUE (task_number);
`, `
  CREATE TABLE operations.runners (
    id uuid PRIMARY KEY,
    provider text NOT NULL CHECK (provider IN ('fixture','claude','codex')),
    slots integer NOT NULL CHECK (slots BETWEEN 1 AND 4),
    seen_at timestamptz NOT NULL DEFAULT now()
  );
`, `
  ALTER TABLE operations.jobs ADD COLUMN agent_provider text
    CONSTRAINT jobs_agent_provider_check CHECK (agent_provider IN ('fixture','claude','codex'));
`];

/** Run with a query callback bound to one connection for the entire transaction. */
export async function migrate(query: (sql: string) => Promise<unknown>): Promise<void> {
  await query('BEGIN');
  try {
    await query("SELECT pg_advisory_xact_lock(hashtext('voice-fleet-migrations'))");
    await query('CREATE SCHEMA IF NOT EXISTS operations');
    await query('CREATE TABLE IF NOT EXISTS operations.migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    for (let i = 0; i < migrations.length; i++) {
      // Conditional execution keeps the callback independent of driver-specific result types.
      await query(`DO $migration$ BEGIN IF NOT EXISTS (SELECT 1 FROM operations.migrations WHERE version = ${i + 1}) THEN ${migrations[i]} INSERT INTO operations.migrations(version) VALUES (${i + 1}); END IF; END $migration$`);
    }
    await query('COMMIT');
  } catch (error) {
    try { await query('ROLLBACK'); } catch { /* Preserve the migration failure. */ }
    throw error;
  }
}

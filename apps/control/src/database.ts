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
`, `
  CREATE TABLE operations.sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_number integer GENERATED ALWAYS AS IDENTITY NOT NULL UNIQUE,
    name text NOT NULL UNIQUE CHECK (length(name) <= 32 AND name ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
    project text,
    parent_session_id uuid REFERENCES operations.sessions(id)
  );
  ALTER TABLE operations.jobs ADD COLUMN session_id uuid REFERENCES operations.sessions(id);
  CREATE INDEX jobs_session_history ON operations.jobs(session_id, task_number DESC);
  CREATE UNIQUE INDEX jobs_one_active_session_turn ON operations.jobs(session_id)
    WHERE session_id IS NOT NULL AND status IN ('queued','running','waiting','verifying','publishing');

  CREATE TABLE operations.session_limits (
    singleton boolean PRIMARY KEY CHECK (singleton),
    running_jobs integer NOT NULL CHECK (running_jobs >= 0),
    saved_sessions integer NOT NULL CHECK (saved_sessions >= 0)
  );
  INSERT INTO operations.session_limits(singleton, running_jobs, saved_sessions)
    SELECT true, count(*)::integer, 0 FROM operations.jobs
    WHERE status = 'running';

  -- The conditional row update is rechecked after concurrent writers commit.
  -- Counting jobs inside an INSERT snapshot would miss concurrent admissions.
  CREATE FUNCTION operations.account_running_job() RETURNS trigger LANGUAGE plpgsql AS $account$
  DECLARE
    delta integer := 0;
  BEGIN
    IF TG_OP <> 'INSERT' AND OLD.status = 'running' THEN
      delta := delta - 1;
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.status = 'running' THEN
      delta := delta + 1;
    END IF;
    IF delta <> 0 THEN
      UPDATE operations.session_limits SET running_jobs = running_jobs + delta
        WHERE singleton AND (delta < 0 OR running_jobs < 10);
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Running job limit reached' USING ERRCODE = '23514', CONSTRAINT = 'fleet_running_job_limit';
      END IF;
    END IF;
    RETURN NULL;
  END
  $account$;
  CREATE TRIGGER jobs_account_running AFTER INSERT OR UPDATE OF status OR DELETE ON operations.jobs
    FOR EACH ROW EXECUTE FUNCTION operations.account_running_job();

  CREATE FUNCTION operations.account_saved_session() RETURNS trigger LANGUAGE plpgsql AS $account$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      UPDATE operations.session_limits SET saved_sessions = saved_sessions + 1
        WHERE singleton AND saved_sessions < 1000;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Saved session limit reached' USING ERRCODE = '23514', CONSTRAINT = 'fleet_saved_session_limit';
      END IF;
    ELSE
      UPDATE operations.session_limits SET saved_sessions = saved_sessions - 1 WHERE singleton;
    END IF;
    RETURN NULL;
  END
  $account$;
  CREATE TRIGGER sessions_account_saved AFTER INSERT OR DELETE ON operations.sessions
    FOR EACH ROW EXECUTE FUNCTION operations.account_saved_session();
`, `
  CREATE TABLE identity.plugin_links (
    issuer text COLLATE "C" NOT NULL CHECK (btrim(issuer) <> ''),
    subject text COLLATE "C" NOT NULL CHECK (btrim(subject) <> ''),
    name varchar(32) COLLATE "C" NOT NULL CHECK (name ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
    binding text COLLATE "C" NOT NULL CHECK (binding ~ '^[0-9a-f]{64}$'),
    PRIMARY KEY (issuer, subject, name)
  );
`, `
  CREATE TABLE identity.pairings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), issuer text NOT NULL, subject text NOT NULL,
    display_name text NOT NULL, session_id text NOT NULL, generation text NOT NULL,
    code_hash text NOT NULL UNIQUE, proof_hash text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','claimed','revoked')),
    grant_kind text CHECK (grant_kind IN ('read','followup')),
    created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
    CHECK ((status = 'pending' AND grant_kind IS NULL) OR status = 'revoked' OR (status IN ('approved','claimed') AND grant_kind IS NOT NULL))
  );
  CREATE TABLE identity.pairing_attempts (
    issuer text NOT NULL, subject text NOT NULL, window_start timestamptz NOT NULL, attempts integer NOT NULL,
    PRIMARY KEY (issuer,subject)
  );
`, `
  CREATE TABLE identity.paired_events (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    pairing_id uuid NOT NULL REFERENCES identity.pairings(id), event_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('started','progress','completed','failed','blocked')),
    occurred_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    delivered_at timestamptz, UNIQUE(pairing_id,event_id)
  );
  CREATE INDEX paired_events_pending ON identity.paired_events(sequence) WHERE delivered_at IS NULL;
  CREATE TABLE identity.paired_event_limits (
    pairing_id uuid PRIMARY KEY REFERENCES identity.pairings(id),
    window_start timestamptz NOT NULL, attempts integer NOT NULL
  );
`, `
  CREATE TABLE identity.hosted_devices (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), proof_hash text NOT NULL, code_hash text NOT NULL UNIQUE,
    descriptors jsonb NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','claimed','revoked')),
    issuer text, subject text, grant_kind text CHECK (grant_kind IN ('read','followup')),
    created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
    CHECK ((issuer IS NULL) = (subject IS NULL)),
    CHECK ((status='pending' AND issuer IS NULL AND grant_kind IS NULL) OR (status IN ('approved','claimed') AND issuer IS NOT NULL AND grant_kind IS NOT NULL) OR status='revoked')
  );
  CREATE TABLE identity.hosted_previews (
    device_id uuid NOT NULL REFERENCES identity.hosted_devices(id), issuer text NOT NULL, subject text NOT NULL,
    expires_at timestamptz NOT NULL, PRIMARY KEY(device_id,issuer,subject)
  );
  CREATE TABLE identity.hosted_bindings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), device_id uuid NOT NULL REFERENCES identity.hosted_devices(id),
    provider text NOT NULL CHECK (provider IN ('claude','codex')), display_name text NOT NULL,
    session_id text NOT NULL, generation text NOT NULL, revoked_at timestamptz,
    UNIQUE(device_id,provider,session_id,generation)
  );
  CREATE TABLE identity.hosted_throttle (
    bucket text PRIMARY KEY, window_start timestamptz NOT NULL, attempts integer NOT NULL
  );
`, `
  CREATE TABLE identity.hosted_events (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, binding_id uuid NOT NULL REFERENCES identity.hosted_bindings(id),
    event_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('started','progress','completed','failed','blocked')),
    occurred_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz, UNIQUE(binding_id,event_id)
  );
  CREATE INDEX hosted_events_pending ON identity.hosted_events(sequence) WHERE delivered_at IS NULL;
  CREATE TABLE identity.hosted_event_limits (binding_id uuid PRIMARY KEY REFERENCES identity.hosted_bindings(id), window_start timestamptz NOT NULL, attempts integer NOT NULL);
`, `
  CREATE TABLE identity.paired_instruction_requests (pairing_id uuid NOT NULL REFERENCES identity.pairings(id), request_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(pairing_id,request_id));
`, `
  CREATE TABLE identity.hosted_instruction_requests (binding_id uuid NOT NULL REFERENCES identity.hosted_bindings(id), request_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(binding_id,request_id));
`, `
  ALTER TABLE identity.hosted_events ADD COLUMN result text CHECK (result IS NULL OR (kind='completed' AND result IN ('edit_checked_js','edit_checked')) OR (kind='failed' AND result='edit_unavailable'));
`, `
  ALTER TABLE identity.hosted_events ADD COLUMN claim_token uuid, ADD COLUMN claim_until timestamptz;
`, `
  CREATE TABLE identity.hosted_environment_grants (
    issuer text NOT NULL, subject text NOT NULL, name text NOT NULL,
    catalog_hash text NOT NULL, version uuid NOT NULL DEFAULT gen_random_uuid(),
    permissions jsonb, changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (issuer,subject,name)
  );
`, `
  CREATE TABLE identity.hosted_provision_requests (
    issuer text NOT NULL, subject text NOT NULL, name text NOT NULL, request_key text NOT NULL,
    version uuid NOT NULL, request_hash text NOT NULL, accepted boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (issuer,subject,name,request_key)
  );
`, `
  CREATE TABLE identity.hosted_managers (
    issuer text NOT NULL, subject text NOT NULL, version uuid NOT NULL DEFAULT gen_random_uuid(),
    bindings jsonb, PRIMARY KEY (issuer,subject)
  );
`, `
  CREATE TABLE identity.launcher_grants (
    issuer text NOT NULL, subject text NOT NULL, project text NOT NULL, provider text NOT NULL,
    version uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE, catalog_hash text NOT NULL,
    manager_version uuid, share_answers boolean NOT NULL DEFAULT false,
    PRIMARY KEY(issuer,subject,project,provider)
  );
  CREATE TABLE identity.launcher_tickets (
    ticket_hash text PRIMARY KEY, proof_hash text UNIQUE NOT NULL, grant_version uuid NOT NULL,
    expires_at timestamptz NOT NULL
  );
  ALTER TABLE identity.hosted_devices ADD COLUMN launcher_version uuid;
  CREATE INDEX hosted_children ON identity.hosted_devices(launcher_version) WHERE launcher_version IS NOT NULL;
  -- A child is usable only while both the original manager and its project grant are live.
  CREATE VIEW identity.active_launchers AS
    SELECT g.*,jsonb_array_length(m.bindings)-1 AS explicit_targets FROM identity.launcher_grants g
    JOIN identity.hosted_managers m ON m.issuer=g.issuer AND m.subject=g.subject AND m.version=g.manager_version
    JOIN identity.hosted_bindings b ON b.id=(m.bindings->0->>'id')::uuid AND b.revoked_at IS NULL
    JOIN identity.hosted_devices d ON d.id=b.device_id AND d.issuer=g.issuer AND d.subject=g.subject
      AND d.status='claimed' AND d.grant_kind='followup' AND d.launcher_version IS NULL;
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

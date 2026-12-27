import type { Provider } from './runner';
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';

export const operations = pgSchema('operations');
export const identity = pgSchema('identity');
export const sessions = operations.table('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionNumber: integer('session_number').generatedAlwaysAsIdentity().notNull().unique(),
  name: text('name').notNull().unique(),
  project: text('project'),
  parentSessionId: uuid('parent_session_id').references((): AnyPgColumn => sessions.id),
}, table => [
  check('sessions_name_check', sql`length(${table.name}) <= 32 AND ${table.name} ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'`),
]);

export const jobs = operations.table('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  requestId: text('request_id').notNull().unique(),
  goal: text('goal').notNull(),
  status: text('status').notNull().default('queued'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  leaseId: uuid('lease_id'),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  project: text('project'),
  agentProvider: text('agent_provider').$type<Provider>(),
  instructionSequence: bigint('instruction_sequence', { mode: 'bigint' }).notNull().default(0n),
  taskNumber: integer('task_number').generatedAlwaysAsIdentity().notNull().unique('jobs_task_number_unique'),
  sessionId: uuid('session_id').references(() => sessions.id),
}, table => [
  check('jobs_status_check', sql`${table.status} IN ('queued','running','waiting','verifying','publishing','completed','failed','cancelled')`),
  check('jobs_agent_provider_check', sql`${table.agentProvider} IN ('fixture','claude','codex')`),
  check('jobs_lease_pair', sql`(${table.leaseId} IS NULL) = (${table.leaseExpiresAt} IS NULL)`),
  index('jobs_queue').on(table.status, table.createdAt),
  index('jobs_expired_leases').on(table.leaseExpiresAt).where(sql`${table.status} = 'running'`),
  index('jobs_session_history').on(table.sessionId, table.taskNumber.desc()),
  uniqueIndex('jobs_one_active_session_turn').on(table.sessionId)
    .where(sql`${table.sessionId} IS NOT NULL AND ${table.status} IN ('queued','running','waiting','verifying','publishing')`),
]);

export const events = operations.table('events', {
  sequence: bigint('sequence', { mode: 'bigint' }).generatedAlwaysAsIdentity().primaryKey(),
  jobId: uuid('job_id').notNull().references(() => jobs.id),
  kind: text('kind').notNull(),
  payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('events_job').on(table.jobId, table.sequence),
  uniqueIndex('events_instruction_request').on(table.jobId, sql`(${table.payload}->>'requestId')`).where(sql`${table.kind} = 'instruction'`),
]);

export const approvals = operations.table('approvals', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobId: uuid('job_id').notNull().references(() => jobs.id),
  operation: text('operation').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  decision: text('decision'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, table => [
  check('approvals_decision_check', sql`${table.decision} IN ('approved','denied')`),
  check('approvals_check', sql`(${table.decision} IS NULL) = (${table.decidedAt} IS NULL)`),
  index('approvals_job').on(table.jobId),
]);

export const runners = operations.table('runners', {
  id: uuid('id').primaryKey(),
  provider: text('provider').notNull(),
  slots: integer('slots').notNull(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  check('runners_provider_check', sql`${table.provider} IN ('fixture','claude','codex')`),
  check('runners_slots_check', sql`${table.slots} BETWEEN 1 AND 4`),
]);

export const migrations = operations.table('migrations', {
  version: integer('version').primaryKey(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
});
export const sessionLimits = operations.table('session_limits', {
  singleton: boolean('singleton').primaryKey(),
  runningJobs: integer('running_jobs').notNull(),
  savedSessions: integer('saved_sessions').notNull(),
}, table => [
  check('session_limits_singleton_check', sql`${table.singleton}`),
  check('session_limits_running_jobs_check', sql`${table.runningJobs} >= 0`),
  check('session_limits_saved_sessions_check', sql`${table.savedSessions} >= 0`),
]);
export const pairings = identity.table('pairings', {
  id: uuid('id').primaryKey().defaultRandom(),
  issuer: text('issuer').notNull(), subject: text('subject').notNull(),
  displayName: text('display_name').notNull(), sessionId: text('session_id').notNull(), generation: text('generation').notNull(),
  codeHash: text('code_hash').notNull().unique(), proofHash: text('proof_hash').notNull(),
  status: text('status').notNull().default('pending'), grantKind: text('grant_kind'),
  createdAt: timestamp('created_at',{withTimezone:true}).notNull().defaultNow(), expiresAt: timestamp('expires_at',{withTimezone:true}).notNull(),
});
export const pairingAttempts = identity.table('pairing_attempts', {
  issuer: text('issuer').notNull(), subject: text('subject').notNull(),
  windowStart: timestamp('window_start',{withTimezone:true}).notNull(), attempts: integer('attempts').notNull(),
}, table => [primaryKey({columns:[table.issuer,table.subject]})]);
export const pairedEvents = identity.table('paired_events', {
  sequence: bigint('sequence',{mode:'bigint'}).generatedAlwaysAsIdentity().primaryKey(),
  pairingId: uuid('pairing_id').notNull().references(()=>pairings.id),
  eventId: text('event_id').notNull(), kind: text('kind').notNull(),
  occurredAt: timestamp('occurred_at',{withTimezone:true}).notNull(),
  createdAt: timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
  deliveredAt: timestamp('delivered_at',{withTimezone:true}),
});
export const pairedEventLimits = identity.table('paired_event_limits', {
  pairingId: uuid('pairing_id').primaryKey().references(()=>pairings.id),
  windowStart: timestamp('window_start',{withTimezone:true}).notNull(), attempts: integer('attempts').notNull(),
});
export const launcherGrants = identity.table('launcher_grants', {
  issuer:text('issuer').notNull(),subject:text('subject').notNull(),project:text('project').notNull(),provider:text('provider').notNull(),
  version:uuid('version').notNull().defaultRandom().unique(),catalogHash:text('catalog_hash').notNull(),
  managerVersion:uuid('manager_version'),shareAnswers:boolean('share_answers').notNull().default(false),
},table=>[primaryKey({columns:[table.issuer,table.subject,table.project,table.provider]})]);
export const launcherTickets = identity.table('launcher_tickets', {
  ticketHash:text('ticket_hash').primaryKey(),proofHash:text('proof_hash').notNull().unique(),
  grantVersion:uuid('grant_version').notNull(),expiresAt:timestamp('expires_at',{withTimezone:true}).notNull(),
});
export const hostedDevices = identity.table('hosted_devices', {
  launcherVersion:uuid('launcher_version'),
  id:uuid('id').primaryKey().defaultRandom(), proofHash:text('proof_hash').notNull(), codeHash:text('code_hash').notNull().unique(),
  descriptors:jsonb('descriptors').notNull(), status:text('status').notNull().default('pending'), issuer:text('issuer'), subject:text('subject'), grantKind:text('grant_kind'),
  createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(), expiresAt:timestamp('expires_at',{withTimezone:true}).notNull(),
});
export const hostedPreviews = identity.table('hosted_previews', {
  deviceId:uuid('device_id').notNull().references(()=>hostedDevices.id), issuer:text('issuer').notNull(), subject:text('subject').notNull(), expiresAt:timestamp('expires_at',{withTimezone:true}).notNull(),
}, table=>[primaryKey({columns:[table.deviceId,table.issuer,table.subject]})]);
export const hostedBindings = identity.table('hosted_bindings', {
  id:uuid('id').primaryKey().defaultRandom(), deviceId:uuid('device_id').notNull().references(()=>hostedDevices.id), provider:text('provider').notNull(), displayName:text('display_name').notNull(), sessionId:text('session_id').notNull(), generation:text('generation').notNull(), revokedAt:timestamp('revoked_at',{withTimezone:true}),
});
export const hostedThrottle = identity.table('hosted_throttle', {
  bucket:text('bucket').primaryKey(),windowStart:timestamp('window_start',{withTimezone:true}).notNull(),attempts:integer('attempts').notNull(),
});
export const hostedEvents = identity.table('hosted_events', {
  sequence:bigint('sequence',{mode:'bigint'}).generatedAlwaysAsIdentity().primaryKey(),bindingId:uuid('binding_id').notNull().references(()=>hostedBindings.id),eventId:text('event_id').notNull(),kind:text('kind').notNull(),occurredAt:timestamp('occurred_at',{withTimezone:true}).notNull(),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),deliveredAt:timestamp('delivered_at',{withTimezone:true}),result:text('result'),claimToken:uuid('claim_token'),claimUntil:timestamp('claim_until',{withTimezone:true}),
});
export const hostedEventLimits = identity.table('hosted_event_limits', {bindingId:uuid('binding_id').primaryKey().references(()=>hostedBindings.id),windowStart:timestamp('window_start',{withTimezone:true}).notNull(),attempts:integer('attempts').notNull()});
export const pairedInstructionRequests = identity.table('paired_instruction_requests', {
  pairingId:uuid('pairing_id').notNull().references(()=>pairings.id),requestId:text('request_id').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
},table=>[primaryKey({columns:[table.pairingId,table.requestId]})]);
export const hostedInstructionRequests = identity.table('hosted_instruction_requests', {
  bindingId:uuid('binding_id').notNull().references(()=>hostedBindings.id),requestId:text('request_id').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
},table=>[primaryKey({columns:[table.bindingId,table.requestId]})]);
export const hostedEnvironmentGrants = identity.table('hosted_environment_grants', {
  issuer:text('issuer').notNull(), subject:text('subject').notNull(), name:text('name').notNull(),
  catalogHash:text('catalog_hash').notNull(), version:uuid('version').notNull().defaultRandom(),
  permissions:jsonb('permissions'), changedAt:timestamp('changed_at',{withTimezone:true}).notNull().defaultNow(),
},table=>[primaryKey({columns:[table.issuer,table.subject,table.name]})]);
export const hostedProvisionRequests = identity.table('hosted_provision_requests', {
  issuer:text('issuer').notNull(),subject:text('subject').notNull(),name:text('name').notNull(),
  requestKey:text('request_key').notNull(),version:uuid('version').notNull(),requestHash:text('request_hash').notNull(),
  accepted:boolean('accepted').notNull().default(false),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
},table=>[primaryKey({columns:[table.issuer,table.subject,table.name,table.requestKey]})]);
export const hostedManagers = identity.table('hosted_managers', {
  issuer:text('issuer').notNull(), subject:text('subject').notNull(),
  version:uuid('version').notNull().defaultRandom(), bindings:jsonb('bindings'),
},table=>[primaryKey({columns:[table.issuer,table.subject]})]);
export const schema = { launcherGrants, launcherTickets, hostedManagers, hostedProvisionRequests, hostedEnvironmentGrants, hostedInstructionRequests, pairedInstructionRequests, hostedEvents, hostedEventLimits, hostedDevices, hostedPreviews, hostedBindings, hostedThrottle, pairedEvents, pairedEventLimits, pairings, pairingAttempts, jobs, sessions, session_limits: sessionLimits, events, approvals, runners, migrations };

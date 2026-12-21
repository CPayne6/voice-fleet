import type { Provider } from './runner';
import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgSchema, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const operations = pgSchema('operations');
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
}, table => [
  check('jobs_status_check', sql`${table.status} IN ('queued','running','waiting','verifying','publishing','completed','failed','cancelled')`),
  check('jobs_agent_provider_check', sql`${table.agentProvider} IN ('fixture','claude','codex')`),
  check('jobs_lease_pair', sql`(${table.leaseId} IS NULL) = (${table.leaseExpiresAt} IS NULL)`),
  index('jobs_queue').on(table.status, table.createdAt),
  index('jobs_expired_leases').on(table.leaseExpiresAt).where(sql`${table.status} = 'running'`),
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
export const schema = { jobs, events, approvals, runners, migrations };

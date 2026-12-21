# Database development

Production uses PostgreSQL through `pg` Pool or Client and Drizzle's node-postgres adapter. The query-only adapter supports PGlite tests; use distinct selected column names with it and do not rely on its transactions. Schema declarations live in `apps/control/src/schema.ts`; keep them aligned with the SQL migrations.

Use Drizzle for ordinary typed reads and safe updates. Keep concurrency-sensitive operations in explicit SQL where their atomic semantics matter: job creation with its event and approval, claims and leases, instruction ordering, completion and notifications. Do not split these statements into separate calls.

Migrations remain the ordered SQL in `apps/control/src/database.ts`, run automatically on one connection inside a transaction protected by a PostgreSQL advisory lock. Append migrations rather than changing applied versions. Image rollback does not reverse migrations; back up before deployment and test restoration into a separate empty database as described in [deployment](../README.md#deployment).

For real PostgreSQL verification on Windows, prepare the disposable binaries with `infra/check-postgres/prepare.ps1`, run `pnpm build`, then `node infra/check-postgres/windows.cjs` without arguments. It creates and removes a local temporary cluster, runs a fixture worker and checks API creation, history, notifications and listener recovery. It uses no provider credentials. PGlite tests complement this check; they do not replace the production driver test.

# Backup and recovery

Run backups from the deployment directory with the same Compose project name and `.env` used by the running stack. Choose a new absolute path in a private directory on a filesystem with enough free space:

```sh
bash infra/host/backup.sh /secure/backups/fleet-2026-01-01.dump
```

The script writes a PostgreSQL custom-format archive with mode 0600, refuses to overwrite a destination and checks that `pg_restore --list` can read it. That check is not a full restore test. Backups contain sensitive job data: encrypt and copy them off-host, protect the key, and periodically test a restore. Separately protect the `.env`, runner settings, gateway credentials, and model files. Do not put credentials in the database archive.

Retained patches are separate from PostgreSQL, under the runner's `FLEET_ARTIFACT_DIR` (the packaged runner defaults to `/var/lib/voice-fleet/results`). Back up that directory with its ownership and restrictive permissions. Its files refer to job IDs and repository base commits, so preserve the matching repository objects and configuration. A database dump and a file copy are not an atomic combined snapshot: stop job submissions and the runner, wait for active work to finish, and take both backups together when a consistent recovery point is required. Never expose retained patches or credentials publicly.

## Test a restore

Restore only to a **separate, newly created empty database** on an isolated PostgreSQL instance or Compose project. Do not run these commands against the production database. The PostgreSQL version and roles must be compatible; the example uses the disposable instance's `db` service and `postgres` role:

```sh
docker compose -p fleet-restore -f /path/to/isolated-compose.yaml exec -T db createdb -U postgres fleet_restore
docker compose -p fleet-restore -f /path/to/isolated-compose.yaml exec -T db pg_restore -U postgres -d fleet_restore --no-owner --no-privileges --exit-on-error < /secure/backups/fleet-2026-01-01.dump
```

The isolated Compose configuration and instance must already exist; verify its project, host and database before running either command. Inspect schemas, migration versions, jobs and matching patch files, then exercise a disposable application against the restored database. Investigate any errors before relying on the backup. Restoring production or replacing its data is a separate, deliberate operation: stop traffic and workers, preserve the current database and files, verify the target and migration compatibility, then follow an approved recovery plan. Restart services and workers only after validation. Image rollback alone does not reverse database migrations.

### Repeatable Windows recovery check

With Node and pnpm installed, run `pnpm build` and prepare the disposable PostgreSQL binaries with `infra/check-postgres/prepare.ps1`, then ensure compatible `pg_dump.exe` and `pg_restore.exe` and their dependencies are available in `artifacts/pg-check/bin`, and run `node infra/check-postgres/recovery.cjs` from the repository root. The embedded PostgreSQL bundle prepared by that script may omit these client utilities; in that case install matching trusted client binaries separately. It creates a temporary local cluster on an available loopback port, migrates and populates a source database, makes and lists a custom dump, restores it to a separate empty database, and verifies ORM reads and migration replay. It stops and removes its generated cluster. It does not use an existing database or Docker. The cluster is test data only; this does not replace testing an actual backup and its retained patch files.


On Linux, the same check accepts `FLEET_TEST_PG_BIN` pointing to a compatible PostgreSQL binary directory and `FLEET_TEST_PG_SHARE` pointing to its matching PostgreSQL share directory. Build the app first and run `node infra/check-postgres/recovery.cjs` as an unprivileged user. Set the dynamic library path as needed for extracted binaries. These binaries must include initdb, pg_ctl, pg_dump and pg_restore.

## Recover a retained patch offline

Each new `FLEET_ARTIFACT_DIR/<job-uuid>/<lease-uuid>.json` is a private version 1 manifest containing the project name (or null for the default), configured branch, exact base commit, validated patch, its UTF-8 SHA-256, and check outcome. The database contains job history and worker evidence; the manifest does not contain provider output or repository paths. Older files lack the version, branch, and hash and cannot be checked against a stored digest. A digest detects accidental corruption, not malicious replacement; protect and authenticate backups separately.

Keep a trusted offline copy of the matching repository containing the exact base commit. A branch name alone is insufficient after the branch advances or history is pruned. In a disposable checkout, verify the file's `patchSha256` against the UTF-8 bytes of its `patch` value, verify the repository identity against your separately protected project configuration, and check out the manifest's full `base` commit in detached state. Run `git apply --check` on the extracted patch, then apply it only after review. Never apply an untrusted patch to a production checkout. If the base object or matching repository is unavailable, the manifest alone cannot reconstruct the result. Match job and lease IDs to the restored database and retained artifacts; a database restore does not itself restore patches.

To verify and extract a version 1 manifest without running Git, use explicit absolute paths in a private directory:

```sh
node infra/host/recover-patch.cjs /secure/results/JOB/LEASE.json /secure/recovery/task.patch
```

The command refuses existing destinations and legacy manifests, verifies the stored digest, writes the patch with mode 0600, and prints only the base, project, branch, and check result. It does not apply the patch or authenticate the manifest. Review the patch and verify the trusted repository and base as described above before using it.

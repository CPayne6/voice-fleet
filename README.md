# Voice Fleet

Run independent coding tasks from a headset and hear only the updates that need attention. See the [scaffolding plan](docs/PLAN.md) for the proposed system and delivery order.

Start with the [hosted and self-hosted quickstart](docs/QUICKSTART.md). Operators can review [hosted deployment](docs/HOSTED.md) or the [private Linux trial](docs/SETUP.md#private-only-cloudflare-trial). Android builds exist; a real deployment, sign-in, headset and provider test are still needed. Execution is opt-in.

The shared web and Tauri design system is documented in [Fleet theme](packages/theme/README.md).

Developers integrating an external agent can start with the [third-party integration guide](docs/THIRD-PARTY.md).

## Native agent plugins

The local [Fleet Connect plugin](packages/fleet-connect/PLUGIN.md) can create a new Fleet-managed session or, with explicit local and owner consent, cooperatively link the current Claude Code or Codex chat. The existing chat receives a phone instruction only while it is explicitly waiting, keeps its normal tool permissions, and never treats a phone request as permission approval. Sharing answers is optional. Node.js 22, a compatible local agent CLI, a Fleet server and owner sign-in are required.

The repository catalogs are for local installation and testing; they are not a public plugin listing. See the [offline Codex checks](infra/plugin-codex-check/README.md) for verified behavior and limits.

## Connect other platforms

Open the private account portal at `/login.html`. Under **More tools → Connected apps**, connect the [voice plugins](docs/PLUGINS.md) you want to use. Try “list connected apps”, “describe app work”, then “ask work for status of atlas”. For session lists and permission-controlled follow-ups, see [session connectors](docs/CONNECTORS.md).

## Try typed session commands

For the [local USB and browser fixture](docs/USB-DEMO.md), run `pnpm demo:usb`.

From the repository root, install dependencies with `pnpm install --frozen-lockfile` and run `pnpm demo:sessions`. Type one transcript per line. Use sample text only because the terminal prints each accepted message verbatim as JSON.

```text
list sessions on cloud
check session atlas on lab
tell session atlas on lab to review the tests
tell session atlas on cloud to check the login form
/swap
tell session atlas on lab to review the tests
/log
/quit
```

Both simulated providers have an `atlas`. Lab initially refuses the instruction while waiting. Cloud accepts it for `cloud/atlas-17`. After `/swap`, lab accepts the next instruction for `lab/atlas-42`. Compare the two entries in `/log`.

To try a stale target, type `/replace cloud`, then `/reconnect`, then `tell session atlas on cloud to check the build`. The simulator creates fresh Fleet clients with the same grants. The replacement keeps its name and opaque ID, but its generation has changed. The adapter hides it and `/log` stays unchanged. Restart the demo to restore both sessions.

The simulator uses [generation-pinned follow-ups](docs/CONNECTORS.md#pin-a-conversation-for-writes). Even if a provider reassigns both the grant and the ID, the guarded endpoint must refuse a different conversation. This depends on the provider checking the binding atomically.

This exercises the transcript parser, voice routing, connector policy and [HTTP adapter](examples/http-adapter/) on two disposable loopback ports. The providers record deliveries in memory until exit. The simulator ignores Fleet configuration, disables local jobs and uses no microphone, LiveKit connection, database or external agent.

## Local preview

Run `pnpm preview` from the repository root and open http://127.0.0.1:3211/. This loopback-only review server uses an in-memory database with sample jobs. New jobs run a fixed fixture, without a provider or cloud connection. Data disappears when the server stops; press Ctrl+C to stop it. Unset `PGHOST` before starting. This preview is for local review, not production.

## Worker checks

Run `pnpm test:browser` with Chrome installed. Playwright submits a job in one browser context and checks the result in both desktop and phone layouts using disposable embedded Postgres. Screenshots land in `artifacts/`. Run `pnpm test` for the access, queue, restart, worker and parser tests.

With a dedicated development database, set `FLEET_WORKER_MODE=fixture` before starting the API to process the queue with a temporary file check. This consumes queued jobs regardless of their description. One job runs at a time. An interrupted lease fails after eleven minutes without automatic retry.

For provider jobs, see [runner setup](docs/RUNNER.md). A separate Linux service uses disposable Docker containers and a [credential gateway](infra/gateway/README.md). The host saves validated patches locally. Real provider execution and deployment remain unverified.

Use Node 22 and pnpm 10.26.2 from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm dev
```

Configure the development database below before starting the app to enable jobs. Open [the dashboard](http://127.0.0.1:3210/) in two tabs, queue a job, select it in the second tab and cancel it. Both tabs should update. Restart the app and check that the job still has both events. Without a database only the [notification demo](http://127.0.0.1:3210/demo) works. Stop with Ctrl+C.

- `apps/client` adapts the [Vite React TypeScript starter](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) from create-vite 9.4.1. See [license](apps/client/LICENSE).
- `apps/control` hosts the dashboard, API and Socket.IO server. Production requires Cloudflare Access on HTTP and live connections. Local development without Access is loopback only.
- `packages/fleet` contains the notification policy and tests. It expects ordered, trusted events and keeps state in memory for one simulation.

## Development database

The backend uses separate PostgreSQL 17 development and production stores, with identity, operations, and conversations schemas. Set DEV_DB_PASSWORD and run `docker compose -f compose.dev.yaml up -d db`. For `pnpm dev`, set PGHOST=127.0.0.1, PGPORT=5433, PGDATABASE=fleet_dev, PGUSER=postgres, and PGPASSWORD to the development password. Without PGHOST the app remains in simulation mode. Migrations run automatically.

SQLite is planned for installed devices; browsers use IndexedDB. There is no staging database.

## Deployment

Use the [private-only deployment checklist](docs/SETUP.md#private-only-cloudflare-trial) for Linux, routing and device compatibility.


Push to GitHub main with Actions enabled and package write access. After the first successful build, copy the release bundle described in [Linux setup](docs/SETUP.md) to `/opt/voice-fleet` on the Linux server. Use lowercase names below. For private images, run `docker login ghcr.io` with read-only package access as the deployment user.

```sh
cd /opt/voice-fleet
# Edit the existing .env without overwriting its secrets:
# FLEET_IMAGE=ghcr.io/owner/repository
# FLEET_TAG=<full commit SHA from image.env.example>
# POSTGRES_PASSWORD=<strong unique password>
# CF_ACCESS_TEAM=<team slug without .cloudflareaccess.com>
# CF_ACCESS_AUD=<application audience tag>
# CF_ACCESS_OWNER=<your sign-in email>
# COMPOSE_PROFILES=
# TUNNEL_TOKEN=
chmod 600 .env
bash infra/host/install.sh --download-model
curl http://127.0.0.1:3210/health
```

The PostgreSQL 17 Compose service uses database fleet_prod and user postgres and a private persistent volume. Set POSTGRES_PASSWORD in the existing .env before startup; migrations run automatically.

Back up with `docker compose exec -T db pg_dump -U postgres -d fleet_prod > fleet-backup.sql`. Protect the backup and copy it off-host. Test restores on an isolated database first. To restore a trusted backup, stop application traffic, verify the target, and run `docker compose exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d empty_restore_target < fleet-backup.sql`. Replace empty_restore_target with a fresh database name. Image rollback does not revert migrations.

For a registry deployment with the packaged host runner, follow the [coordinated update guide](docs/SETUP.md#coordinated-registry-updates). Replace any existing Compose-only cron job. The following entry requires a deployment account with Docker and runner service management access.

```cron
*/5 * * * * cd /opt/voice-fleet && bash infra/host/update.sh
```

For a local-build or registry rollback, follow the [deployment rollback guide](docs/DEPLOYMENT.md). It covers the PostgreSQL backup, Compose project and overrides, paired control and Whisper services, matching runner, and authenticated phone checks. Keep the known-good tag pinned until you are ready to upgrade again.

## Private routing

Follow the [private route validation checklist](docs/DEPLOYMENT.md#verify-the-private-only-route) for dashboard sign-in, LiveKit signaling and media checks.

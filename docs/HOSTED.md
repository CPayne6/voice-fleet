# Hosted owner and device ingress

For a read-only configuration checklist, see [operator readiness](SETUP.md#optional-operator-readiness-checklist). It does not verify real phone or provider access.

The hosted control entrypoint is `node apps/control/dist/hosted-main.js`. It requires a PostgreSQL database (`PGHOST` and standard `PG*` settings), `CF_ACCESS_TEAM`, `CF_ACCESS_AUD`, `FLEET_HOSTED_OWNER_ORIGIN`, and `FLEET_HOSTED_DEVICE_ORIGIN`. The origins must be distinct HTTPS origins without paths. The process listens only on loopback: owner port 3210 and device port 3212 by default, configurable with `FLEET_HOSTED_OWNER_PORT` and `FLEET_HOSTED_DEVICE_PORT`.

Set `FLEET_UI` to the absolute path of the built client directory when running a packaged installation; it must contain `index.html` and `login.html`.

Configure the HTTPS reverse proxy so the owner origin reaches only the owner port and is protected by an interactive Cloudflare Access application whose audience is `CF_ACCESS_AUD`. Allow the intended owners in that Access application; each verified issuer and subject has its own devices, voice room, notifications and socket room. The application verifies the signed Access assertion on every owner request. Forward the assertion and preserve the browser's Origin header. Owner writes require the exact configured owner origin and JSON. Point the device origin only at the device port; it exposes limited enrollment and proof-bound device operations and must not route to the owner port. Configure ingress rate limits and prevent direct access to the loopback ports by untrusted local processes.

The user opens the device-provided owner link, signs in and reviews the finite list of self-reported bindings and requested permission before granting access. Read is the default; follow-up is a separate explicit grant. Device proofs are held by the agent and are never included in the owner link. Revocation is immediate for new requests and checked again before results or notifications are delivered; it cannot recall work already accepted by an external provider.

The account page lists claimed sessions by the agent-supplied alias, provider, session and generation. Choose **View session** to check the exact session's status; an optional agent update appears only when the agent shares one. A follow-up grant enables **Send instruction** for that session. An acceptance receipt means the agent accepted the request, not that work completed. Check the same session later for progress; if delivery cannot be confirmed, inspect the agent before sending again. The local workspace path is not sent to Fleet, so an alias is a user-supplied label rather than verified repository identity.

For voice, say “list sessions on paired,” “check session alpha on paired,” or “tell session alpha on paired to check the result.” Replace `alpha` with the exact alias. Duplicate aliases are reported as ambiguous and are never automatically selected; choose distinct aliases. Unqualified instructions are not routed to a guessed project.

Local synthetic verification can be repeated after `pnpm build` with `node --test apps/control/dist/hosted-instructions.test.js` and `node infra/hosted-typed-check/browser.cjs`. These use temporary databases and simulated agents; they do not prove live provider or headset behavior.

For voice, configure the existing `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_URL`, `LIVEKIT_INTERNAL_URL` and `FLEET_LOCAL_STT=1` settings and the local speech service described in [VOICE-SERVICE.md](VOICE-SERVICE.md). Hosted voice rooms only access that owner's paired sessions; global jobs, projects and plugins are unavailable. Production reverse proxies must support WebSockets on the owner origin. No provider is configured automatically.

Optionally set both `FLEET_CONNECT_ARCHIVE_URL` and `FLEET_CONNECT_ARCHIVE_SHA256` after publishing a verified local-connect archive. The URL must be on the exact device origin without a query or fragment, and the digest must be 64 lowercase hexadecimal characters. Serve the pinned archive directly without redirects. The capability is omitted when not configured; do not put credentials in the archive or URL.

Only after verifying that exact pinned archive supports local `--allow-edits`, the operator may also set `FLEET_CONNECT_ARCHIVE_SUPPORTS_EDITS=1` to expose the optional per-workspace checkbox. This capability advertises compatibility; it grants no write permission. Local opt-in and a separate current follow-up grant are both required. Revocation checks are not atomic with every local filesystem write, so they cannot retract a write that has already begun.

These settings describe a deployment; they do not provision Cloudflare, a database, LiveKit, speech recognition, or provider credentials. Test the ingress and recovery procedures in an isolated environment before admitting owners.

## Linux package and service

Build the Linux archive using `bash infra/host/package.sh` on Linux x86-64, or obtain the matching CI archive and checksum. Verify the checksum before extraction. Install Node 22 at `/usr/bin/node`, provision a dedicated database and application role, and create the unprivileged system user and group `fleet-hosted`. Place each verified, extracted release in its own root-owned directory under `/opt/voice-fleet/releases/`; inspect its `REVISION` and make `/opt/voice-fleet/current` point to that release. Do not point it at an unverified or writable-by-service directory.

Copy `infra/host/hosted.env.example` to `/etc/voice-fleet/hosted.env`, set its values for the dedicated database, Access application and separate origins, and make the file root-owned with mode 0600. Set the optional voice values only after provisioning those services. Copy `infra/host/voice-fleet-hosted.service` to `/etc/systemd/system/`, run `systemctl daemon-reload`, then start and enable `voice-fleet-hosted.service`. The service reads credentials through its environment file and cannot write the release tree. Review the unit and paths before enabling it; do not run the existing Compose installer or host worker for hosted mode.

From the extracted release, check both loopback listeners with:

```sh
node infra/host/hosted-ready.cjs
```

The checker defaults to ports 3210 and 3212; export `FLEET_HOSTED_OWNER_PORT` and `FLEET_HOSTED_DEVICE_PORT` if the service uses different values. Each `/health` response checks a database query; the checker also verifies that anonymous owner access is rejected and the device listener does not expose the owner account route. These checks do not validate Cloudflare, voice, provider access, or external TLS. Verify the reverse proxy and an authenticated browser separately.

For optional local Heart speech, see [Kokoro setup](../infra/kokoro/README.md#hosted-systemd). It runs as a separate loopback-only service and requires an explicit Control setting.

## Upgrade and restore

Before an upgrade, stop new submissions and the hosted service, take a protected PostgreSQL custom-format backup of the dedicated database with compatible `pg_dump`, and save the root-owned environment file and proxy configuration separately. Use a new backup path and verify the dump with `pg_restore --list`; test restoration into a separate empty database as described in [RECOVERY.md](RECOVERY.md). The Compose-specific backup helper in that guide is for the self-host stack, not this hosted service.

Extract and verify the new release into a new root-owned directory, preserve the previous release and database backup, update the `current` symlink, and start the service. Startup runs forward migrations before opening either listener. Check the service logs and run `node infra/host/hosted-ready.cjs` from the new release. Switching the symlink back does not reverse database migrations; only restore a database after explicitly verifying the target and compatibility. Never restore over a live database without stopping traffic and preserving the existing data. Device grants and event state live in PostgreSQL; the database backup and protected service configuration must both be available for recovery.

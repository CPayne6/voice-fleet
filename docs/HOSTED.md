# Hosted owner and device ingress

## Automatic enrollment on a trusted workstation

An operator can run one Fleet launcher for one account, provider and canonical project directory. The phone can then request empty, Fleet-managed sessions under **Session managers**. Each new session gets its own binding and can receive instructions directly from the approved voice manager. The provider starts on the first instruction. Existing Claude Code, Codex and Agent of Empires chats still require their own links.

This path requires the hosted service and launcher to share loopback networking. Use a trusted workstation, a private account and a dedicated, non-sensitive project. The launcher is trusted to choose the configured local workspace and installed provider executable. The server verifies its credential and workspace digest. There is no remote attestation or OS isolation against code running as that user. Keep the launcher profile, deployment settings and state outside the project, inaccessible to models and other users. Do not expose the loopback port or log Authorization headers or request bodies.

1. From the connector package directory on Linux, prepare private storage and a distinct 32-byte provisioning token. Use new paths for every launcher.

   ```sh
   umask 077
   mkdir -p /private/fleet/atlas/state
   node -e "require('node:fs').writeFileSync('/private/fleet/atlas/token',require('node:crypto').randomBytes(32).toString('base64url'),{flag:'wx',mode:0o600})"
   node agent-launcher.cjs init /private/fleet/atlas/profile https://YOUR_DEVICE_ORIGIN codex atlas /projects/atlas /private/fleet/atlas/state
   ```

2. The last command prints the project, provider, proof hash and workspace hash. Add the authenticated owner's exact `issuer` and `subject` to that JSON object and put it in the `launchers` array of a private JSON file. Point `FLEET_AGENT_LAUNCHERS_FILE` at its absolute path. Keep the generated private profile local. Only the helper needs its proof.
3. Configure a separate entry under `connectors` in the private `FLEET_HOSTED_ENVIRONMENTS_FILE`. Use the same issuer and subject, `name` of `workstation`, `driver` of `http-environment`, `projects` of `["atlas"]`, `allowProvision` set to true, `baseUrl` of `http://127.0.0.1:3416`, `timeoutMs` of 20000 and `token` set to the contents of the token file. Keep both JSON files owner-only (0600). Use the same account for both entries, with separate credentials for each launcher. Restart hosted Fleet.
4. Run `node launcher-server.cjs /private/fleet/atlas/profile /private/fleet/atlas/token 3416` as the trusted local agent user. Keep this service running. On the signed-in phone, choose and save a voice manager with follow-up permission. In **Future agents**, review the project and provider and select **Allow future agents**. Answer sharing is off by default. New agents have no edit permission and cannot become managers.
5. In **Session managers**, allow creation for `atlas` on `workstation`. Choose **Create session**. Look for the requested name with a short session suffix under **Paired agents**. Wait for it to come online before delegating. A name only identifies the display label. Delegation must use the binding, exact session and generation. Creation carries no task text. A manager can target at most 20 sessions.

Each enrollment ticket expires after 60 seconds and is bound to one fresh agent credential. Reusing a successful creation key returns its original receipt. The launcher keeps private request records and resumes registered agents on restart. An interrupted enrollment with no receipt stays blocked. Check the paired list for an orphan and revoke it before creating a replacement. Stop the listener with SIGINT or SIGTERM. Retain the state directory for safe restarts.

**Revoke access** under Session managers prevents further creation through that grant. **Revoke launcher** or saving new manager settings invalidates the project grant and its descendants. Neither action recalls work already accepted. Remove a retired profile and state only after revoking access and stopping the listener. AoE remains a separate create-only option.

Offline checks after a build are `node --test apps/control/dist/hosted-launchers.test.js` and `node infra/hosted-ui-check/launcher.cjs`. They use temporary storage, simulated identity and a scripted provider.

## Service configuration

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

## Optional session managers

Management grants only allow creating empty sessions. The manager never receives a task, lists chats, delivers replies or grants access to an agent. For real commands, open Fleet Connect in the new session and approve that session separately. Revoking manager access stops new creation requests. It leaves existing sessions and independently paired agents alone.

On the hosted service set `FLEET_HOSTED_ENVIRONMENTS_FILE` to an absolute path to a private, regular JSON file (mode 600 or 400, up to 64 KiB). Keep it outside the release tree. Use the verified Cloudflare issuer and the owner's exact subject. Each catalog entry belongs to one account. Unassigned accounts never see that entry. Hosted Fleet never reads the single-owner `FLEET_CONNECTORS_FILE` as a shared catalog.

```json
{
  "connectors": [{
    "issuer": "https://team.cloudflareaccess.com",
    "subject": "<verified-owner-subject>",
    "name": "lab",
    "driver": "http-environment",
    "baseUrl": "https://provider.example.invalid/fleet",
    "token": "<owner-specific-provision-only-token>",
    "projects": ["atlas", "web"],
    "allowProvision": true
  }]
}
```

Replace placeholders locally. Use a separate, narrowly scoped credential for each owner. The server defaults to creation disabled. Only deployment operators can configure endpoints, credentials and project definitions. Never expose a raw daemon socket to an internet-facing control process. See [connector configuration](CONNECTORS.md#management-environments) for the private AoE option and HTTP contract.

On your phone open the authenticated account page at `/login.html`. Under **Session managers**, select the projects to authorize and choose **Allow session creation**. Choose one approved project, enter a short session name and select **Create session**. Pair the new conversation through **Connect agents** when ready. Use **Revoke access** to remove creation access before changing the selection.

The owner API exposes `GET /api/environments` for a redacted catalog. Use the latest `revision` and `version` returned for the entry on every same-origin JSON POST. Under `/api/environments/:name/`, `approve` needs both values plus `projects` and `canProvision: true`, `revoke` needs only those two values, and `provision` adds `project`, `name` and a unique `idempotencyKey`. The first two operations return 204. A 202 confirms the manager accepted creation. If delivery is uncertain, inspect the manager before trying again. The server reserves the request key before dispatch and never automatically repeats an ambiguous request.

Grants persist in PostgreSQL. The server rechecks each grant before and after dispatch. A changed catalog entry invalidates its earlier grant. Restarting the service requires refreshing an already open page. Revocation cannot recall work already accepted by a provider.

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

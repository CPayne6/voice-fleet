# Opt-in Linux host runner

## Optional background GitHub drafts

Publication is off by default. To enable it on a Linux runner, install GitHub CLI and set `FLEET_DRAFT_REPOS=owner/repository` in the runner environment. Use comma-separated exact names for multiple repositories. Set `FLEET_GITHUB_TOKEN_FILE` to the absolute path of a private file readable by the runner account (mode 600) outside all repositories. Scope the token to the intended repositories with permission to push branches and open pull requests. Keep it out of the worker image, project settings and gateway.

Only direct HTTPS GitHub checkouts matching the list qualify. The checkout itself remains unauthenticated, so this path requires public read access. After a task completes with a retained patch and a passing configured check, the host commits the staged change, pushes a task-specific branch and requests a draft against the configured base. It never merges. The job history records a confirmed URL or an unconfirmed attempt. If publication fails or the host stops, the patch remains on disk and a branch may already exist. Check GitHub before retrying manually. No automatic retry is scheduled.

## Named projects

For a single coding runner, add `FLEET_PROJECTS=atlas,web` to the server's private Compose settings. Add the corresponding map to the same private .env before generating runner.env, or directly to the systemd runner environment file, using single quotes to preserve JSON.

```dotenv
FLEET_REPOSITORIES_JSON='{"atlas":{"remote":"/srv/git/atlas.git","base":"develop","check":["npm","test"]},"web":{"remote":"https://github.com/owner/web.git","base":"main","check":["npm","run","test:browser"]}}'
```

Use the same map on every coding runner consuming this queue. Keep names stable while jobs are pending. Recreate the control service and restart idle runners after changes. Say â€œFleet, queue project Atlas to review the color scheme.â€ The API allows only configured names. Missing runner mappings fail the job before checkout. Unnamed tasks use the existing default repository.

Each project can override the runner's default check with a `check` argument array and choose a locally available worker image with an `image` field containing its full SHA-256 image ID. Omitted settings inherit the runner defaults. Prepare the selected image with the coding clients, dependencies and any browser binaries needed by the project. Check commands execute inside the job container. Only the operator's runner configuration can set these overrides.

## Packaged server

### Static frontend checks

Enable the browser option in the worker workflow to include Chromium and Playwright. For a local build, first build the normal worker as `fleet-worker:ci`, then run `docker build -f infra/worker/Dockerfile.browser -t fleet-worker:browser infra/worker`. Pin that image's ID for the frontend project.

For a static site, set the project's `check` to `["node","/opt/fleet/browser.cjs","public","main"]`. For a build output directory use `["node","/opt/fleet/browser.cjs","dist","main","npm","run","build"]`. The optional build command runs first. Include project dependencies in the image and exclude generated build output from Git.

The check serves local assets to Playwright through request interception. It requires the specified selector to become visible at 390Ã—844 and 1280Ã—900, checks horizontal overflow, page exceptions, missing local assets and console errors, and captures each viewport in temporary container storage. Screenshots disappear with the container. This tests a static entry page. Apps requiring a running API or specific interactions need a project test suite. A passing check does not establish visual correctness.

### Tested Chromium worker artifact

[Linux CI run 50869290464](https://github.com/CPayne6/voice-fleet/actions/runs/50869290464) at `3767e31` used `claude_version=2.1.139`, `codex_version=0.114.0` and `browser=true`. Chromium passed the static page check. Both coding clients created and corrected a file through a scripted gateway. The container runner returned corrected patches with passing repository checks. The downloaded archive checksum and image ID file matched the workflow log. Live provider credentials, model behavior and home-server execution remain unverified.

[Codex 0.179.0 failed](https://github.com/CPayne6/voice-fleet/actions/runs/50868370084) at the first file edit in both Docker tests. The [clean-container diagnostic](https://github.com/CPayne6/voice-fleet/actions/runs/50870689539) could write directly, but Linux denied creation of a user namespace and Codex failed at bubblewrap setup before writing the test file. This narrows the failure to sandbox setup without identifying which host policy denied the operation.

Codex 0.179.0 [requires bubblewrap for restricted writes](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/linux-sandbox/src/linux_run_main.rs) and [requests a fresh user namespace](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/linux-sandbox/src/bwrap.rs). Treat 0.114.0 as a diagnostic candidate only. Its [older default sandbox](https://github.com/openai/codex/blob/rust-v0.114.0/codex-rs/core/src/features.rs) lacks some protections for Git and Codex metadata. Keep Codex disabled on incompatible hosts. For a new candidate, rerun the full workflow with the same restrictions and verify the runner on the intended host before enabling provider jobs.

Download the `fleet-worker-image` artifact from the trusted run to the runner host. It contains `worker-image.tar`, `worker-image.tar.sha256` and `worker-image.id`. Before loading it, compare the checksum and image ID files with the trusted workflow log. In that directory, use the same rootless Docker daemon and account that will run jobs (substitute the actual UID):

```sh
export DOCKER_HOST=unix:///run/user/1001/docker.sock
sha256sum -c worker-image.tar.sha256 || exit 1
docker load -i worker-image.tar || exit 1
IMAGE_ID=$(docker image inspect --format '{{.Id}}' fleet-worker:ci) || exit 1
test "$IMAGE_ID" = "$(cat worker-image.id)" || { echo 'Image ID mismatch'; exit 1; }
printf '%s\n' "$IMAGE_ID"
```

Use the resulting full local ID in the runner generator below. Artifacts expire after three days. To build another candidate, dispatch **Build worker image** with the inputs above and verify its own checksum and ID. Base images and dependencies can change between runs.

### Build the worker directly on Linux

Skip this step if loading a CI image. In the extracted release, use the same rootless Docker daemon as the gateway. Set CLAUDE_VERSION and CODEX_VERSION to the exact npm versions you intend to install. Both are required even when only one provider is enabled. In Bash:

```bash
for version in "$CLAUDE_VERSION" "$CODEX_VERSION"; do
  [[ $version =~ ^[0-9]+[.][0-9]+[.][0-9]+$ ]] || { echo 'Set both exact CLI versions'; exit 1; }
done
docker build -f infra/worker/Dockerfile --build-arg "CLAUDE_VERSION=$CLAUDE_VERSION" --build-arg "CODEX_VERSION=$CODEX_VERSION" -t fleet-worker:ci infra/worker || exit 1
IMAGE_ID=$(docker image inspect --format '{{.Id}}' fleet-worker:ci) || exit 1
```


### Check local repository access

Run this for the default repository and each local named-project repository, using the same branch configured for that project:

```sh
sudo -u fleet-runner /usr/bin/node /opt/voice-fleet/infra/host/repo-access.cjs /srv/git/project.git main
```

The check invokes Git upload-pack against the local path with the same Git configuration isolation as checkout. It does not fetch from a network remote or change the repository. It verifies that the configured branch is advertised. Git may refuse a repository owned by another account even when filesystem permissions allow reading it; ordinary system and global `safe.directory` settings are disabled by the runner. Prefer a trusted, runner-owned mirror under `/srv/git`, updated by a controlled process, with read and directory traversal permissions for `fleet-runner`. Do not use a global `safe.directory=*` exception. The runner service uses `ProtectHome=true`, so repositories under home directories may be inaccessible even when this command succeeds outside the service sandbox. Verify access in the service's actual sandbox and ensure any parent directories are traversable. This check does not test the Docker worker or the service sandbox.

### Runner setup

From the extracted release, run `node infra/host/runner.cjs fixture` for a disposable queue only. For real work, use the following form instead. Prepare the [gateway](../infra/gateway/README.md), internal network and worker image on the same rootless Docker daemon owned by the fleet-runner account first. Run the generator as a deployment operator with access to that daemon and the private server settings. Supply the actual socket path, network, repository and full local image ID. The generator requires a healthy container on that network with the `fleet-gateway` alias and `REQUIRE_OPENAI=1` for Codex or `REQUIRE_ANTHROPIC=1` for Claude. The bundled gateway sets these from the configured key-file variables. Custom gateways must expose the same alias, health status and provider marker; this check does not contact a provider or prove CLI compatibility.

```sh
node infra/host/runner.cjs codex /srv/git/project.git main "$IMAGE_ID" fleet-private /run/user/1001/docker.sock
```

Use `claude` for Claude Code. The generator checks image and network metadata and writes a private `runner.env` once. Keep it outside version control. The generator also copies optional FLEET_REPOSITORIES_JSON and FLEET_CHECK_JSON from the private .env. Use full local image IDs for project overrides and set FLEET_PROJECTS separately for voice routing. Check that each local repository is readable by fleet-runner. Provide the dedicated account read and traversal access to the packaged runner and repository only. Keep the server settings private. The system service manager reads the root-owned environment file.

```sh
# The archive root is private. Grant traversal only to the dedicated account.
# Requires the Linux acl package. Keep .env and runner.env owner-only.
sudo setfacl -m u:fleet-runner:--x /opt/voice-fleet
sudo -u fleet-runner /usr/bin/node -e '
  const fs = require("node:fs");
  for (const file of ["active-runner/dist/worker-main.js", "active-runner/node_modules/@fleet/runner/dist/process.js"])
    fs.accessSync(file, fs.constants.R_OK);
  for (const file of [".env", "runner.env"]) {
    try { fs.accessSync(file, fs.constants.R_OK); }
    catch (e) { if (e.code === "EACCES") continue; throw e; }
    throw Error("Runner must not read " + file);
  }
' || exit 1
sudo install -d -m 700 /etc/voice-fleet
sudo install -m 600 runner.env /etc/voice-fleet/runner.env
sudo install -m 644 infra/runner/voice-fleet-runner.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now voice-fleet-runner
sudo systemctl status voice-fleet-runner
```

The packaged unit expects /opt/voice-fleet and /usr/bin/node. Ensure the rootless daemon starts at boot. After changing settings, restart the runner explicitly when no jobs are active.

## Reproduce the speech-to-patch integration

Run the [Windows voice preparation](VOICE-SERVICE.md), the PostgreSQL preparation below, and `pnpm build`. With the corresponding CLI installed, run `node infra/check-postgres/windows.cjs claude` or `node infra/check-postgres/windows.cjs codex` one at a time. The test uses synthesized audio, a test identity, NestJS, LiveKit, Whisper, a disposable PostgreSQL 17 server, and the installed coding CLI. It holds two tasks open while a spoken correction targets task one. It checks that only the first file changed on the follow-up, validates each saved patch separately against the same starting commit and verifies both proactive responses. A scripted upstream supplies the edits. The test uses a temporary local workspace and does not validate the production Docker boundary, Cloudflare sign-in, a real provider or Bluetooth playback.

## Linux setup

The worker image workflow also launches the compiled host runner against the candidate image on an internal Docker network. Each provider receives a disposable Git bundle, fails a check on the first edit, resumes the same session and must return the corrected patch with a passing check. The gateway uses scripted responses. Run `node infra/check-worker/docker.cjs` after building the runner and tagging the local test image `fleet-worker:ci`. This check requires Linux Docker and does not need provider credentials.

Before exporting a worker image, CI runs its installed Claude and Codex clients with external networking disabled. Each client creates a temporary file and revises it in a resumed turn. A scripted upstream feeds deterministic tool calls through the local gateway. The check verifies actual file contents and session history. It cannot demonstrate live model behavior or provider authentication. To repeat with locally installed clients, run `pnpm build` followed by `node infra/check-worker/clients.cjs` from the repository root. The test uses temporary profiles, placeholder credentials and loopback endpoints. The Windows test selects the non-admin Codex sandbox within the disposable profile.

CI also runs the NestJS API, Socket.IO and a standalone test worker against PostgreSQL 17 with a test identity. On Windows, run `./infra/check-postgres/prepare.ps1` from the repository root to extract the pinned portable database under ignored artifacts. Run `pnpm build` and `node infra/check-postgres/windows.cjs`. The check creates a private, temporary database on loopback port 25437, interrupts and reconnects its listener, confirms a follow-up reaches the same job, and shuts down the database. Keep the check separate from development and production data.

The example starts two concurrent slots. Set `FLEET_CONCURRENCY` from 1 to 4. Configure `FLEET_CHECK_JSON='["npm","test"]'` in the service environment to run a check in the disposable project after each provider turn. The image must contain the required tooling and dependencies. A failed check marks the job failed and preserves any validated patch. No check is claimed when this option is absent.

The host worker is separate from the web container and consumes jobs from the same PostgreSQL database. The supplied Compose deployment keeps workers disabled and does not publish PostgreSQL. For a runner on the same host, include `compose.runner.yaml` with the base Compose file to bind PostgreSQL to `127.0.0.1:55432`. A runner on another host needs a separately secured private database connection; do not expose PostgreSQL publicly. Use a dedicated database account with appropriate privileges and protect the password. The example uses standard `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` and `PGPASSWORD` settings.

1. On a dedicated Linux supervisor, install Node.js 22.17 or newer and the pnpm version pinned in `package.json`. Check out the same revision as the control service at `/opt/voice-fleet`, then run `pnpm install --frozen-lockfile` and `pnpm build`. Confirm `/usr/bin/node` and `apps/control/dist/worker-main.js` exist; adjust the unit's paths if needed.
2. Create an unprivileged `fleet-runner` user and group with read and execute access to the checkout. Copy `infra/runner/runner.env.example` to `/etc/voice-fleet/runner.env`; fill in the private database connection and keep `FLEET_WORKER_MODE=fixture` initially. Restrict the file to the runner account and administrators, since it contains the database password.
3. Review `infra/runner/voice-fleet-runner.service`, copy it to the systemd unit directory, reload systemd, and explicitly enable and start it when ready. Inspect `systemctl status voice-fleet-runner` and `journalctl -u voice-fleet-runner`. Submit a disposable test job and verify the fixture result before considering real workers. Fixture mode consumes queued jobs using a fixed file check; it does not execute their descriptions.

Real `claude` and `codex` modes are experimental and require a locally available digest-pinned `FLEET_WORKER_IMAGE`, writable `/workspace` for UID 65532, `sleep` and the relevant CLI on PATH. Networking defaults to none; `FLEET_WORKER_NETWORK` must identify an operator-managed internal Docker network. An opt-in image recipe is provided at `infra/worker/Dockerfile`; it installs the official [Claude Code](https://code.claude.com/docs/en/setup) and [Codex CLI](https://github.com/openai/codex) packages and Git, but is not prebuilt or configured with a gateway. Provider execution and output publishing are unverified; container changes are exported as a validated text patch before cleanup. Only enable these modes on an isolated supervisor after validating the image and network.

Prefer rootless Docker on that supervisor. The runner must be configured with the rootless Docker Unix socket using `DOCKER_HOST`; verify the installed runner version supports it and the service user can access that socket. Do not work around this by mounting a privileged Docker socket into the web container or granting the web process Docker access. Rootful Docker access is effectively host-root access. The Node child process boundary alone is not a security sandbox. Confirm the container creation/abort cleanup behavior before using real workers.

Stop the unit before maintenance or database changes. The systemd files are examples, not installed or enabled by this repository.


The manually dispatched **Build worker image** workflow accepts exact CLI versions, builds without pushing, prints the local image ID and uploads an image archive with its SHA-256 checksum. The archive checksum and local image ID are not registry manifest digests. Check the downloaded archive with `sha256sum -c worker-image.tar.sha256`, then run `docker load -i worker-image.tar`. Verify the local image ID matches the trusted workflow result in `worker-image.id`. Set `FLEET_WORKER_IMAGE` to that full sha256 ID or an immutable registry digest reference. Pin and review the base image and dependencies for reproducible production builds; the provided recipe is not reproducible as written.

Set FLEET_REPOSITORY to a trusted local mirror or public HTTPS GitHub URL, FLEET_BASE to its branch and FLEET_ARTIFACT_DIR to /var/lib/voice-fleet/results. The host clones the branch into temporary storage and copies a Git bundle to the disposable container. The runner validates the returned patch against a separate checkout. Each job directory holds a private JSON file containing the base commit and text patch. Binary, symlink, submodule and .github changes are rejected. Results remain local. No automatic push is enabled.

Configure the [gateway](../infra/gateway/README.md) on the internal network before enabling either provider. The worker uses fleet-gateway on port 8080 with placeholder authentication. Only the gateway receives provider keys. Verify compatibility with your pinned CLI versions. Provider access has not been tested.

# Linux server setup

## First deployment

1. Obtain the `voice-fleet-android-arm64` APK artifact and the matching checksum from the manually run **Standalone Android phone** workflow. Obtain `fleet-linux-amd64` and its checksum from a successful main build. Verify each checksum before installing or extracting.
2. On the Linux host, follow **Direct installation** below to configure Access, the tunnel, private media routing and the speech model. Start the core services, then configure the separate runner if coding jobs are needed.
3. Install the APK, connect the phone to the private WARP route, enter the protected HTTPS app origin and sign in. Follow the [Android guide](ANDROID.md) for headset permissions and device checks. The complete deployment and hardware path remains unverified.

## Direct installation without GitHub

Use Linux x86-64 with Docker Engine, Docker Compose v2, Node 22.17 or newer, curl and Git. Place the archive and checksum together in a private, empty directory at `/opt/voice-fleet`. Run as the deployment user.

```sh
cd /opt/voice-fleet
sha256sum -c fleet-linux-amd64.tar.gz.sha256 && tar xzf fleet-linux-amd64.tar.gz
bash infra/host/install.sh
```

The first run creates a private `.env` with generated database and LiveKit credentials and exits. Fill the blanks using the Cloudflare team slug, Access audience, owner email, tunnel token, server LAN IPv4 and LiveKit WSS origin described below. Keep the generated local image and revision. Run `bash infra/host/install.sh --download-model` to download and verify the speech model, check configuration, build the local image and start the core services. For subsequent starts omit the download flag.

Configure the separate [runner](RUNNER.md) and gateway for coding tasks. Before upgrading, back up PostgreSQL and the private settings. Extract the new bundle separately, preserve the installation path, settings, models and Compose project name, then set `FLEET_TAG` to the new `REVISION` before restarting the services and runner.

## GitHub Actions release

For a successful main build, download the matching `fleet-linux-amd64` GitHub Actions artifact. Check the archive with `sha256sum -c fleet-linux-amd64.tar.gz.sha256` and extract it in a fresh private directory. The bundle includes Compose files, instructions, the gateway, and a packaged Node runner. Copy the release image and commit tag from `image.env.example` into the server settings. Preserve the same Compose project name and database volume on upgrades.

With the bundle extracted at `/opt/voice-fleet`, the included systemd service uses `active-runner/dist/worker-main.js`. The link initially points at the bundled runner. Install Node 22.17 or newer and Git. Skip the source build in the runner guide. A working Docker CLI and internal gateway network are required for provider jobs. Never put credentials in the release archive.

This path uses Docker Compose, Cloudflare Access and Tunnel, and a private WARP route for voice media. It has not yet been validated end to end on a home server. Workers are disabled in the supplied production Compose configuration.

1. On the Linux server, install Docker Engine and Compose. Use the extracted release bundle in a private directory such as `/opt/voice-fleet`. Make the published application image available to the server; authenticate to its registry with read-only access if necessary.
2. Create a Cloudflare Access application for the dashboard hostname, allowing only your account. Create a remotely managed tunnel and route that hostname to `http://control:3210`, and a separate voice signaling hostname to `http://livekit:7880`. Both hostnames must reach the tunnel on the Compose network. Keep the connector token private.
3. Download an English GGML model named `ggml-base.en.bin` into a local model directory, following the [whisper.cpp Docker instructions](https://github.com/ggml-org/whisper.cpp#docker). Create a `.env` in the Compose directory with these values and protect it with `chmod 600 .env`:

   ```dotenv
   FLEET_IMAGE=ghcr.io/owner/repository
   FLEET_TAG=main
   POSTGRES_PASSWORD=<strong-unique-password>
   CF_ACCESS_TEAM=<team-slug>
   CF_ACCESS_AUD=<access-application-audience>
   CF_ACCESS_OWNER=<allowed-account-email>
   COMPOSE_PROFILES=tunnel
   TUNNEL_TOKEN=<connector-token>
   FLEET_LAN_IP=<server-private-lan-ip>
   LIVEKIT_URL=wss://voice.example.com
   LIVEKIT_API_KEY=<unique-livekit-key>
   LIVEKIT_API_SECRET=<strong-livekit-secret>
   WHISPER_MODEL_DIR=/absolute/path/to/models
   ```

4. Configure a WARP private route to the server LAN address. Permit TCP 7881 and UDP 7882 only from trusted LAN and WARP clients; do not expose media ports to the public internet. Restrict LAN signaling port 7880 too. Tunnel carries signaling, not WebRTC media. Then run:

   ```sh
   docker compose -f compose.yaml -f compose.voice.yaml -f compose.runner.yaml config --quiet
   docker compose -f compose.yaml -f compose.voice.yaml -f compose.runner.yaml up -d --wait
   curl --fail http://127.0.0.1:3210/health
   ```

   Confirm an unauthenticated request to the dashboard and `/api/jobs` is rejected, then sign in through Access. Check container logs if the health check or voice connection fails. Whisper listens on control's loopback interface; its inference endpoint is not published.

5. Install the [standalone Android APK](NATIVE.md), connect WARP, enter the protected app origin, sign in, then tap Headset to start a call. Say "Fleet, check status". Use the notification to end the call.

6. To process jobs on Linux, follow [runner setup](RUNNER.md). Start with fixture mode on a disposable queue. Provider execution requires a repository, worker image and gateway. These have not been tested live.

## Check the installed Linux stack

From the installation directory, run the check with the same Docker context, Compose project name and profile settings used to start the stack.

```sh
node infra/host/readiness.cjs
node infra/host/readiness.cjs --runner
node infra/host/readiness.cjs --gateway
```

The default checks Compose service state, PostgreSQL health, the local control endpoint with PostgreSQL, internal LiveKit signaling and Whisper inference using generated silence. It checks the tunnel container when selected or present. Use `--runner` to check the systemd unit. Use `--gateway` for a provider runner configured with the bundled unit. It includes the runner check and requires read access to `/etc/voice-fleet/runner.env` and inspection access to its rootless Docker socket. It checks the configured local worker image and internal network, plus gateway health, alias and provider marker.

A failed check exits with status 1 and prints only check labels and results. The check starts no services, submits no jobs, joins no calls and makes no provider requests. Public Access, tunnel routing, client media routing and live provider authentication require separate verification.

## Rehearse the Linux bundle in GitHub Actions

Run **Linux bundle rehearsal** from GitHub Actions to build the Linux archive from the selected ref, verify its checksum and install it on a disposable Ubuntu runner. The workflow downloads and verifies the production Whisper model, checks the running Compose stack and confirms that anonymous dashboard and jobs requests are denied. The containers and database volume are removed at the end of the run.

The rehearsal also starts the packaged runner in fixture mode with two slots. It checks PostgreSQL heartbeat updates, concurrent job claims, completion evidence and a follow-up in the same workspace. It verifies that the runner removes its heartbeat on shutdown. The rehearsal uses generated local settings with the tunnel disabled. Access sign-in, the private phone route, runner systemd setup and provider execution require separate verification.

## Coordinated registry updates

Use this only with the packaged systemd unit, a running production stack and a trusted GHCR image. Protect the install directory from writes by the runner account. The deployment account needs registry read access, Docker, Node, curl, flock and permission to manage the runner service. Back up PostgreSQL before enabling automatic migrations.

Run `bash infra/host/update.sh` from the installation directory. For automatic updates set `FLEET_TAG=main` in the private settings and replace the old Compose cron job with the following entry.

```cron
*/5 * * * * cd /opt/voice-fleet && bash infra/host/update.sh
```

The updater compares local image IDs, defers when jobs are active, and extracts the runner from the same image as the API. It restarts the API and Whisper together, so active calls can briefly reconnect. It checks API health, internal LiveKit signaling and Whisper inference readiness, and systemd service state. These checks do not verify phone media routing. On activation failure it attempts to restore the previous runtime. Database migrations are not reversed. Keep a known working commit tag for rollback. Review old runner directories and local image tags for disk usage. Changes to Compose files, gateway, systemd units or worker images still require separate deployment.

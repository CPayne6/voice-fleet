# Deployment checks and rollback

CI builds the container and starts it with a private PostgreSQL service and disposable Access settings. It waits for health, then checks that unauthenticated requests to the dashboard, demo, jobs API, and approvals API are rejected. A separate job runs the headless Chrome browser and simulated voice checks. Publishing runs only on pushes to main after both jobs pass.

## Verify the private-only route

Use these checks for first activation and after any update or rollback of a [private-only installation](SETUP.md#private-only-cloudflare-trial). Keep the private DNS, private connector, Access audience, origin TLS and device policy consistent with the intended deployment.

| Where | Expected result |
| --- | --- |
| Linux deployment directory | `node infra/host/readiness.cjs` passes. The Compose service list and running containers have no bundled `tunnel` service. Control binds TCP 3210 to loopback, and LiveKit publishes only on the intended private IP. |
| Outside the private network, WARP disconnected | Neither Fleet hostname has a public address or CNAME; neither endpoint can be reached. Review the tunnel's configured routes and WAN port forwarding as well. |
| Enrolled client, signed out or authenticated as a different account | Dashboard, `/api/jobs` and `POST /api/voice/token` require login or deny access. Wrong-account access is denied. Separately confirm that an unauthorized device cannot reach the signaling or ICE routes. |
| Authorized enrolled desktop browser | Valid HTTPS at the exact dashboard origin, owner login, and a successful dashboard and jobs view. Check the dashboard's live updates or reconnect behavior through its same-origin connection. |
| Authorized device, later voice trial | WebView login completes in the Android app if testing Android, the native token request succeeds, and the room establishes WSS with valid TLS and no Access redirect. Check ICE reaches the advertised private address and media works in both directions. To verify UDP, inspect the selected ICE transport or Gateway network logs for UDP 7882. TCP 7881 is a fallback. |

Record pass, fail or unverified for each row. Capture status and transport only. Keep cookies, tokens, authorization headers and credential-bearing URLs out of logs, screenshots and bug reports. A successful HTTPS load of the signaling hostname does not test a WebSocket upgrade or audio. The Linux bundle rehearsal exercises disposable local services and synthetic UDP 7882 media. It does not verify private Access JWT forwarding, WARP, client TLS, an Android sign-in or a headset.

## Prepare the rollback

1. Pause scheduled updates and new submissions. Let active jobs and phone sessions finish before changing the runtime. Record the running release, Compose project name, and image IDs for control, PostgreSQL, LiveKit, Whisper and any gateway or worker images. Keep the current and rollback bundles available.
2. From the current installation directory, using the same Compose project name, run `bash infra/host/backup.sh /absolute/private/path/new-backup.dump`. The script creates a private custom-format PostgreSQL dump and validates its archive listing. Copy it off-host, separately protect the current `.env` and runner settings, and test restoration on an isolated database. Preserve the database volume. API image rollback does not reverse migrations. If the older runtime cannot read the current schema, plan and test database recovery before switching. Restoring a pre-upgrade dump can discard writes since that dump.
3. Verify the checksum for the known-good Linux bundle and extract it in a fresh private directory if the rollback needs its files. Keep the production installation path, original Compose project name, and order of Compose files. Preserve the private Access, tunnel, LiveKit and PostgreSQL settings, Whisper model path, runner environment and gateway credential files. If the existing project name is implicit, keep the installation directory name or set `COMPOSE_PROJECT_NAME` to the existing project name before running any scripts. Avoid `docker compose down -v` and volume pruning.

## Select the activation path

- **Registry image with an active packaged runner and the bundled Compose file set.** In the existing private `.env`, keep the trusted GHCR image and set `FLEET_TAG` to the known-good full commit SHA. Run `bash infra/host/update.sh` from the production directory with the existing project name and a clean deployment shell. The updater defers when jobs are active, selects the runner packaged in the target image, and recreates control and Whisper together. Confirm the reported active image and runner. Check the logs if activation fails or the update is deferred. Keep the rollback tag pinned until the deployment is ready to upgrade again.
- **Local build or a manual registry rollback.** Use the verified target bundle and its matching Compose files and overrides. For a local build, set `FLEET_IMAGE=voice-fleet-local` and set `FLEET_TAG` to the target bundle's `REVISION`. For a manual registry rollback, use the image and immutable tag in the target bundle's `image.env.example` and pull that specific image. Stop the packaged runner before changing its files. Install the matching runner from the target bundle and point `active-runner` to it while the service is stopped. Review any changes to the packaged systemd unit and reload systemd if the unit changes. Keep the production database and private config in place. From the production path, run `node infra/host/preflight.cjs` against the preserved settings and Whisper model. For a local build, use `docker build -t "voice-fleet-local:$(cat REVISION)" -f infra/host/Dockerfile runner`, as in the bundle's installer. Keep PostgreSQL and existing dependencies running. Recreate control and Whisper together so Whisper joins the replacement control container's network namespace.

  ```sh
  docker compose -f compose.yaml -f compose.voice.yaml -f compose.runner.yaml \
    up -d --force-recreate --no-deps --pull never --wait --wait-timeout 150 control whisper
  ```

  Include any site-specific override files in the original order before `up`. Run `config --quiet` with the same file list to validate the configuration without printing private values. Keep other services on known-good images and avoid pulling mutable dependency tags during recovery.

A registry updater run covers the control image and its packaged runner. If the rollback also crosses changes to Compose files, LiveKit, Whisper, the systemd unit, gateway, or worker images, restore the previously verified versions of those parts of the deployment as well. For provider jobs, use the runner account's existing rootless Docker daemon and internal network. Restore the compatible pinned worker image and gateway configuration, preserve the mounted private credential files, and confirm gateway health before starting the matching runner. Start the service again if you stopped it for manual activation and this deployment uses it. See [runner setup](RUNNER.md) and the [gateway guide](../infra/gateway/README.md).

## Verify before resuming traffic

Check `curl --fail http://127.0.0.1:3210/health` and run `node infra/host/readiness.cjs` from the live deployment directory. If using the runner and gateway, check the runner's systemd status and run the readiness tool with `--runner` for runner checks or `--gateway` for runner and gateway checks. Confirm the protected dashboard and `/api/jobs` reject unauthenticated requests, then sign in through Access and verify the dashboard and a disposable job when the runner is enabled.

For a private-only installation, repeat the [private route checks](#verify-the-private-only-route) before resuming traffic. Internal readiness checks cover service health and voice dependencies. For the first authenticated phone session after rollback, connect the phone to the private WARP route, enter the trusted app origin, sign in through Access, and follow the [Android guide](ANDROID.md). Verify the headset route and readiness announcement before saying “Fleet, check status,” tap **Send**, then end the call from the notification. Check application and runner logs before resuming submissions or automatic updates if any check fails.

# Voice Fleet

## Current goal

Connect an Android owner to a reachable Fleet service and an approved manager. Deliver two spoken requests to the intended agent, hear its answers on the locked phone, then reconnect without repeating work. Support hosted accounts and private installation. Keep the operator's coding provider credentials and projects on the agent computer.

## Voice response time

Target under 500 ms from tapping Send to the first meaningful spoken response in the earbuds. Measure explicit Send turns on Android over Wi-Fi and cellular. Report median and 95th percentile, including Bluetooth playback latency. Earcons do not count. This is a target pending device measurements.

Keep the audio session warm and buffer until the owner taps Send. Acknowledge accepted work without waiting for the coding agent. Defer automatic endpointing, speculative transcription and Smart Turn to offline research. Compare whisper.cpp with a streaming sherpa-onnx model on the home server using the same commands and background noise. Track missed and incorrect commands alongside latency.

## Product direction

Run Claude and Codex jobs at home and manage them by voice across phone, desktop and browser. Reuse maintained SDKs and examples for infrastructure. Build the task, approval and notification rules here.

## First usable workflow

With the Android phone locked and earbuds connected, give an agent a goal in plain speech and use the enabled earbud tap to send while the screen stays locked. The notification Send button is also available. The home server acknowledges the task, runs it autonomously and keeps working when the phone disconnects. Ask for progress or give a follow-up instruction to the same agent with another explicit Send. Hear a brief result or blocker. Pause for explicit approval before destructive actions. GitHub work happens in the background. Reviewing a pull request on the phone is never required.

Prove this with one real task and one spoken correction on the same workspace, then two concurrent tasks. Confirm the intended change and its tests from the server. A browser simulation alone does not meet this milestone.

**Current state** — Separate offline tests cover parallel fixture jobs, targeted follow-ups, approval waiting and patch validation. Docker checks on GitHub Actions exercised both installed coding clients and the runner with scripted model responses. Both produced corrected patches that passed a repository check. See [current readiness](#current-readiness) for the outstanding live checks.

**Spoken updates** — Let the notification policy choose when to interrupt. Give the local voice model the task name, verified outcome, evidence, remaining uncertainty and last spoken update. Ask for one natural sentence and an optional decision question. Speak only new information. For a fixture pass, say “The dashboard showed the test job finishing in both views.” For an expired lease, say “The worker stopped responding. The job failed and will not retry automatically.” Keep raw output out of speech. Test examples aloud during gameplay before considering fine-tuning.

## Build order

1. **Identity** — Start with Cloudflare Access for one owner. Adapt [Cloudflare’s JWT example](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) in NestJS. Check signature, issuer, audience, expiry and owner on HTTP and socket connections. Reject direct unauthenticated requests. Prove Tauri login and renewal on Android before adding another identity service.
2. **Task updates** — Adapt the [NestJS Socket.IO gateway](https://github.com/nestjs/nest/tree/master/sample/02-gateways) without Redis. Use HTTP for commands and approvals, sockets for live updates. Persist jobs and numbered events in PostgreSQL 17, with separate development and production stores and identity, operations, and conversations schemas. Run migrations automatically. On reconnect, replay missed events once. Disconnect expired sessions.
3. **Voice** — Adapt LiveKit’s [React](https://github.com/livekit-examples/agent-starter-react) and [Node](https://github.com/livekit-examples/agent-starter-node) examples to Vite and local speech models. Issue [room tokens](https://docs.livekit.io/frontends/build/authentication/endpoint/) from NestJS. Test private media routing with [Cloudflare One Client](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/). The public HTTP tunnel handles the UI, API and WebSockets, not UDP audio.
4. **Devices** — Wrap the shared UI in Tauri. Test locked-screen Sony WF-1000XM6 controls on Android, then iOS. Use native audio plugins as needed. Verify explicit Send, interruption, cues, snooze and digest. Measure p95 response against 500 ms on cellular during two builds.
5. **Workers** — Adapt Claude Code and Codex CLI event streams. Use disposable isolated guests, brokered credentials and a warm standby if memory allows. Gate destructive actions, run tests and Playwright UI checks, then open GitHub PRs.

Installed devices will use SQLite; browsers will use IndexedDB. There is no staging database.

## Deployment

GitHub Actions tests PRs and publishes successful main server builds to GHCR. Android and the isolated worker image require separate, manually dispatched builds. Use [setup and rollback](SETUP.md) for the private Compose stack. Hosted plugin accounts use the [hosted service](HOSTED.md).

## Current readiness

The repository contains the dashboard and authenticated API, PostgreSQL job queue and migrations, LiveKit voice service with local transcription, isolated Linux runner and credential gateway, patch storage, Compose deployment, and Android standalone client. The Android debug APK has been built and signature-verified. Local tests cover fixture workflows and selected queue, voice and runner behavior. These results do not establish a successful production deployment or real provider run.

The Android app has a native foreground voice service, headset controls, reconnect handling and a local SQLite cache of recent replies. Separate Bluetooth input and playback checks succeeded on a Galaxy. The iOS headset test app has passed an unsigned simulator build. Development and production use separate PostgreSQL stores.

The [PC rehearsal](https://github.com/CPayne6/voice-fleet/blob/main/infra/manager-check/README.md) uses disposable sessions. Two consecutive manager requests and replies have passed with scripted agents. Existing linked chats need ongoing host cooperation. A persistent local manager can run independently with explicit opt-in. See [manager modes](MANAGER.md#continuous-manager-mode).

## Operator checklist for a phone release

1. Choose a successful **Test and publish** push on main. Match the commit to the **Standalone Android phone** run. If needed, run `gh workflow run phone.yml --ref main` to build the generic ARM64 test APK. For managed plugin sessions, the worker image is optional. For isolated jobs, use [Build worker image](RUNNER.md) with pinned CLI versions and download the artifact before its three-day expiry.
2. On Linux x86-64 with Node 22.17+ and GitHub CLI access, set `SERVER_RUN` and `PHONE_RUN` to those run numbers. In an empty directory verify the release before starting any service. Run the smoke test on a free loopback port 3210.

   ```bash
   set -eu
   gh run download "$SERVER_RUN" -R CPayne6/voice-fleet -n fleet-linux-amd64 -D linux
   gh run download "$SERVER_RUN" -R CPayne6/voice-fleet -n fleet-connect-prototype -D connector
   gh run download "$PHONE_RUN" -R CPayne6/voice-fleet -n voice-fleet-android-arm64 -D phone
   (cd connector && sha256sum -c SHA256SUMS)
   (cd phone && sha256sum -c voice-fleet-arm64.apk.sha256)
   (cd linux && sha256sum -c fleet-linux-amd64.tar.gz.sha256 && tar -xzf fleet-linux-amd64.tar.gz)
   for run in "$SERVER_RUN" "$PHONE_RUN"; do
     test "$(cat linux/REVISION)" = "$(gh run view "$run" -R CPayne6/voice-fleet --json headSha --jq .headSha)"
   done
   (cd linux && node infra/host/smoke.cjs)
   ```

3. For the plugin path, provision the [hosted service](HOSTED.md) with PostgreSQL, distinct owner and device HTTPS origins, Access, [voice infrastructure](VOICE-DEPLOY.md) and private media routing. From the extracted directory run `node infra/host/operator-ready.cjs --hosted --config /etc/voice-fleet/hosted.env --local` with permission to read the protected settings. Exit 1 indicates a failure. Exit 2 leaves manual or unknown items to verify. The loopback development login cannot serve a phone.
4. Verify the [APK signing key](NATIVE.md) before updating. A different debug key cannot update an existing installation. Preserve the old app and data. Follow [Android setup](ANDROID.md), sign in to the owner origin, then install [Fleet Connect](https://github.com/CPayne6/voice-fleet/blob/main/packages/fleet-connect/PLUGIN.md) on the computer and approve the exact sessions under that account. The connector archive is for CLI mode. Select the [voice manager](MANAGER.md) and enable answer sharing only where needed.
5. Test two spoken instructions on a disposable project and verify the second targets the same session. Interrupt, reconnect and revoke. Confirm the requested reply reaches only that phone and no work repeats. Record the revision, tested phone, network, result and remaining gaps without logging credentials or audio.

## Remaining deployment checks

- Deploy the server, runner, gateway and voice services together; verify Cloudflare Access sign-in and renewal, tunnel routing, authenticated HTTP and sockets, and LiveKit media connectivity on the actual network.
- Run a real provider task and follow-up in the same workspace, then concurrent tasks. Verify isolation, approvals, credentials, saved patches and actual checks. Opt-in draft publication still needs a live GitHub run.
- Install the APK on the target phone and test locked-screen audio, Bluetooth routing, headset taps, interruptions, permissions, reconnect and stopping the call. Confirm the phone's offline voice and session behavior. Device results remain unverified.
- Measure end-of-turn to meaningful spoken response on Wi-Fi and cellular, including Bluetooth playback. The under-500 ms p95 target is unverified; compare transcription options and accuracy under background noise.
- Validate backup and restore, coordinated updates and rollback on the deployed system. Browser offline storage and broader installed-device caching remain future work.

Use [server setup](SETUP.md), [Android setup](ANDROID.md), and [runner setup](RUNNER.md) for configuration and current limitations. Record actual deployment and hardware results before treating this as production-ready.

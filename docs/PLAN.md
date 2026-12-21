# Voice Fleet

## Current goal

Deliver the deployable Voice Fleet foundation first. Package the Android app and connect it to the home server. Wire the NestJS API, PostgreSQL, LiveKit voice service, isolated coding runner, Cloudflare Tunnel and GitHub Actions. Keep the shared Tauri shell ready for desktop and iOS. Defer dashboard polish and additional features until these components can be installed and started together.

The first delivery is an Android APK build workflow, the server deployment configuration, and one short setup guide. Keep development and production databases separate. Record live deployment and hardware checks as outstanding until performed.

## Voice response time

Target under 500 ms from tapping Send to the first meaningful spoken response in the earbuds. Measure explicit Send turns on Android over Wi-Fi and cellular. Report median and 95th percentile, including Bluetooth playback latency. Earcons do not count. This is a target pending device measurements.

Keep the audio session warm and buffer until the owner taps Send. Acknowledge accepted work without waiting for the coding agent. Defer automatic endpointing, speculative transcription and Smart Turn to offline research. Compare whisper.cpp with a streaming sherpa-onnx model on the home server using the same commands and background noise. Track missed and incorrect commands alongside latency.

## Product direction

Run Claude and Codex jobs at home and manage them by voice across phone, desktop and browser. Reuse maintained SDKs and examples for infrastructure. Build the task, approval and notification rules here.

## First usable workflow

With the Android phone locked and earbuds connected, give an agent a goal in plain speech and use the enabled earbud tap to send while the screen stays locked. The notification Send button is also available. The home server acknowledges the task, runs it autonomously and keeps working when the phone disconnects. Ask for progress or give a follow-up instruction to the same agent with another explicit Send. Hear a brief result or blocker. Pause for explicit approval before destructive actions. GitHub work happens in the background. Reviewing a pull request on the phone is never required.

Prove this with one real task and one spoken correction on the same workspace, then two concurrent tasks. Confirm the intended change and its tests from the server. A browser simulation alone does not meet this milestone.

**Current state** — The Android build workflow, native microphone service, authenticated LiveKit room, local transcription, job queue, Linux runner, credential gateway and patch storage are implemented. Local tests cover parallel fixture jobs, targeted follow-ups, approval waiting, and patch validation. A standalone Android APK has been built and signature-verified. Device installation, background Bluetooth audio, Cloudflare, container execution, real provider runs and response latency remain unverified. Physical earbud validation, automatic PR publication and installed device caching remain outstanding.

**Spoken updates** — Let the notification policy choose when to interrupt. Give the local voice model the task name, verified outcome, evidence, remaining uncertainty and last spoken update. Ask for one natural sentence and an optional decision question. Speak only new information. For a fixture pass, say “The dashboard showed the test job finishing in both views.” For an expired lease, say “The worker stopped responding. The job failed and will not retry automatically.” Keep raw output out of speech. Test examples aloud during gameplay before considering fine-tuning.

## Build order

1. **Identity** — Start with Cloudflare Access for one owner. Adapt [Cloudflare’s JWT example](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) in NestJS. Check signature, issuer, audience, expiry and owner on HTTP and socket connections. Reject direct unauthenticated requests. Prove Tauri login and renewal on Android before adding another identity service.
2. **Task updates** — Adapt the [NestJS Socket.IO gateway](https://github.com/nestjs/nest/tree/master/sample/02-gateways) without Redis. Use HTTP for commands and approvals, sockets for live updates. Persist jobs and numbered events in PostgreSQL 17, with separate development and production stores and identity, operations, and conversations schemas. Run migrations automatically. On reconnect, replay missed events once. Disconnect expired sessions.
3. **Voice** — Adapt LiveKit’s [React](https://github.com/livekit-examples/agent-starter-react) and [Node](https://github.com/livekit-examples/agent-starter-node) examples to Vite and local speech models. Issue [room tokens](https://docs.livekit.io/frontends/build/authentication/endpoint/) from NestJS. Test private media routing with [Cloudflare One Client](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/). The public HTTP tunnel handles the UI, API and WebSockets, not UDP audio.
4. **Devices** — Wrap the shared UI in Tauri. Test locked-screen Sony WF-1000XM6 controls on Android, then iOS. Use native audio plugins as needed. Verify explicit Send, interruption, cues, snooze and digest. Measure p95 response against 500 ms on cellular during two builds.
5. **Workers** — Adapt Claude Code and Codex CLI event streams. Use disposable isolated guests, brokered credentials and a warm standby if memory allows. Gate destructive actions, run tests and Playwright UI checks, then open GitHub PRs.

Installed devices will use SQLite; browsers will use IndexedDB. There is no staging database.

## Deployment

GitHub Actions tests PRs and publishes successful main builds to GHCR. Compose polls every five minutes. [Setup and rollback](../README.md#deployment).

## Current readiness

The repository contains the dashboard and authenticated API, PostgreSQL job queue and migrations, LiveKit voice service with local transcription, isolated Linux runner and credential gateway, patch storage, Compose deployment, and Android standalone client. The Android debug APK has been built and signature-verified. Local tests cover fixture workflows and selected queue, voice and runner behavior. These results do not establish a successful production deployment or real provider run.

The Android app has a native foreground voice service, headset controls, reconnect handling and a local SQLite cache of recent replies. The browser and Tauri shell are available; iOS remains scaffolding. Development and production use separate PostgreSQL stores; there is no staging database.

## Remaining deployment checks

- Deploy the server, runner, gateway and voice services together; verify Cloudflare Access sign-in and renewal, tunnel routing, authenticated HTTP and sockets, and LiveKit media connectivity on the actual network.
- Run a real provider task and follow-up in the same workspace, then concurrent tasks. Verify isolation, approvals, credentials, saved patches and actual checks. Opt-in draft publication still needs a live GitHub run.
- Install the APK on the target phone and test locked-screen audio, Bluetooth routing, headset taps, interruptions, permissions, reconnect and stopping the call. Confirm the phone's offline voice and session behavior. Device results remain unverified.
- Measure end-of-turn to meaningful spoken response on Wi-Fi and cellular, including Bluetooth playback. The under-500 ms p95 target is unverified; compare transcription options and accuracy under background noise.
- Validate backup and restore, coordinated updates and rollback on the deployed system. Browser offline storage and broader installed-device caching remain future work.

Use [server setup](SETUP.md), [Android setup](ANDROID.md), and [runner setup](RUNNER.md) for configuration and current limitations. Record actual deployment and hardware results before treating this as production-ready.

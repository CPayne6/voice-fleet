# Rehearse the voice manager locally

Use this check to distinguish a working plugin and voice pipeline from phone or deployment problems. It creates disposable owner and device listeners on loopback, migrates an in-memory PostgreSQL database and signs a short-lived local identity using a fresh test key. No real provider credentials, cloud sign-in, phone, microphone or audio playback are used. The rehearsal shuts down after the check. It does not replace a running Fleet service.

## Transcript test

From a source checkout with dependencies installed and Node 22 on the path, run these commands at the repository root.

```sh
pnpm exec tsc -b apps/control
node --test apps/control/dist/manager-delegation-flow.test.js
```

Linux is fastest. Windows uses protected local storage for disposable plugin credentials and can take several minutes. A sandbox that prevents starting Windows PowerShell can block enrollment.

## Managed edits with installed coding clients

With the same build and both clients on the path, run `node infra/manager-check/edits.cjs`. Append `codex` or `claude` to run only that client. The command uses temporary client homes, isolated Git repositories, scripted replies over loopback, a simulated signed-in owner and phone transcripts. It never requires an API key. Windows protected state can take several minutes.

The persistent manager delegates the first edit to Atlas. The harness reconnects the phone, replays the old operation, then requests a correction. It verifies the provider session ID and prior context, exactly two local model requests, real file changes, Git diff and JavaScript syntax checks, and targeted replies. It also refuses an unapproved project and a revoked binding. Only the dedicated Atlas binding opts into file edits and sharing. Automatically enrolled agents remain read-only. This check does not exercise a physical phone or live model.

### Add generated speech to the managed edits

On Windows, run `node infra/manager-check/edits.cjs --speech` to test both clients or append `codex` or `claude` to select one. This mode reads the local development speech preset `~/.fleet-local-voice.json` or the Whisper and Kokoro environment variables below. The WSL Node path is only required for the separate plugin rehearsal. Stop other local speech tests first. The launcher needs ports 8080 and 8880 free.

Each request travels through Kokoro and Whisper before the voice manager receives the actual transcript. The fixture requires the intended edit and correction, allowing spoken numbers to be represented as digits. The manager replies through Fleet's authenticated speech endpoint under the fixture identity. Whisper then checks the synthesized response for the changed file count, Git diff check and JavaScript syntax result. Audio stays in memory. No microphone, speaker or headset is used. Omit `--speech` to run the original transcript-only path.

## Two spoken requests on Windows and WSL

Use the same compiled checkout. This adds the existing [speech service guards](../hosted-spoken-edit-check/README.md), a pinned Windows whisper.cpp b5907 server and model, and an existing WSL [Kokoro Heart](../kokoro/README.md) virtual environment. WSL's default distribution must have Node 22, Python, `wslpath`, `timeout` and access to the checkout. WSL localhost forwarding must already work. The launcher never downloads models, installs tools, changes the firewall or stops an existing listener.

In PowerShell set these five paths to trusted existing files and directories. The Node and Python paths refer to WSL. Only the Whisper paths refer to Windows.

```powershell
$env:FLEET_SPOKEN_LINUX_NODE = '/absolute/path/to/node'
$env:FLEET_SPOKEN_WHISPER_BIN = 'C:\absolute\path\Release\whisper-server.exe'
$env:FLEET_SPOKEN_WHISPER_MODEL = 'C:\absolute\path\ggml-base.en.bin'
$env:FLEET_SPOKEN_KOKORO_PYTHON = '/absolute/path/to/env/bin/python'
$env:FLEET_SPOKEN_KOKORO_MODELS = '/absolute/path/to/models'
node infra/manager-check/run.cjs
```

The check verifies the Whisper binary and model, then starts private speech services on loopback ports 8080 and 8880. Kokoro checks its local model files. If either port is busy the launcher stops before starting services. Leave any existing service alone. After the conflicting service is no longer needed, rerun the command.

## What a pass means

- Two fixed synthetic requests go through Kokoro and Whisper. Both must match the expected words. A mismatch stops the run without substituting a transcript. No microphone capture or audio file is involved.
- The hosted owner API accepts the test identity, rejects anonymous access and refuses a speech request from the wrong origin. Three real plugin instances link to simulated chats. The fixture selects one manager and explicitly allows two targets.
- A phone stand-in asks the manager to check Atlas and Beacon. The two scripted workers respond out of order. The manager checks each request's result, rejects duplicate and stale requests, and returns one response only to the requesting phone.
- The same listening window accepts a correction for Atlas alone. The manager checks the exact session and a fresh request ID, then sends the second result. Explicit stop ends the window. Both authenticated responses produce valid 24 kHz mono PCM WAVs in memory.

The test replaces the model's decisions, phone transport and sign-in provider. A pass does not verify LiveKit media, Bluetooth, real model quality, a deployed account or an unattended continuous listener. The test plugin opts in to answer sharing. Ordinary links keep their configured permissions.

## Runtime artifacts

The repository marketplace supplies the interactive plugin. The separate Fleet Connect archive contains `agent-launcher.cjs` and `launcher-server.cjs` for operator-managed provisioning. These launchers are not needed for this simulation. A provisioned session still needs an authorized agent connection before it can receive instructions.

The check uses [jose](https://github.com/panva/jose), [PGlite](https://github.com/electric-sql/pglite), [Kokoro](https://github.com/hexgrad/kokoro) and the [whisper.cpp server](https://github.com/ggml-org/whisper.cpp/tree/master/examples/server) through Fleet's existing integrations.

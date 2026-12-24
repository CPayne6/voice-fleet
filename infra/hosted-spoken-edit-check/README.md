# Synthetic hosted speech-to-edit rehearsal

This opt-in source-checkout test uses Windows and WSL, a generated local SAPI
voice, the real local whisper.cpp server, the hosted owner/device HTTP logic,
a packed Fleet Connect executable and a scripted coding-agent stand-in. The
agent edits temporary Git repositories using the ordinary opt-in edit and
check path. Optional local Kokoro generates the fixed completion message
through the authenticated owner speech route. It does not start LiveKit,
open a microphone, use a phone, call a real coding model, provision an account
or expose a public listener.

The spoken request is generated into an in-memory 16 kHz PCM stream. The
recognized transcript is checked for the exact `atlas` session on `paired`
and the expected harmless instruction before the Linux fixture receives it.
There is no target remapping or fuzzy fallback. The fixture also verifies the
other repository is targeted only by its separate request, exact Git and
JavaScript checks, owner isolation, ambiguous/read-only denial and revocation.
With optional Kokoro enabled it verifies missing authentication and wrong
Origin are rejected, then validates the authenticated WAV in memory. Only
fixed pass/fail stages are printed; no audio or transcript is written or logged.

## Prepare an isolated Linux checkout

Use a committed source checkout with Node 22 and dependencies installed on
Windows. The WSL distribution needs Node 22, pnpm, Git, tar, OpenSSL and a
pre-existing pnpm package cache. No dependency or model is downloaded by the
test. Create a **new, disposable** Linux directory, archive the committed
checkout into it, run `pnpm install --offline --frozen-lockfile` and `pnpm
build` there. The source archive must include this fixture and the matching
Control and Fleet Connect source; do not point the test at a production
workspace. Delete only that disposable directory and archive after testing.
The Windows checkout must also have `pnpm build` completed.

On the development PC used for the 2026-12-24 rehearsal, the existing Linux
Node 22 distribution and offline pnpm cache were under the user's
`voice-fleet-release.uVlkOvNN` cache. The pinned Windows whisper.cpp b5907
server and `ggml-base.en.bin` were in the existing `artifacts/rtc-check`
fixture. A pre-existing local Kokoro virtual environment and model directory
were used for the optional speech step. These paths are operator-specific and
are not provisioned or downloaded by this fixture.

## Run on the PC

Use an installed Microsoft Zira Desktop voice and Windows PowerShell. Set
these environment variables to **existing local paths**, then run from the
checkout root:

```powershell
$env:FLEET_SPOKEN_LINUX_ROOT = '/absolute/disposable/linux/checkout'
$env:FLEET_SPOKEN_LINUX_NODE = '/absolute/linux/node22/bin/node'
$env:FLEET_SPOKEN_START_SERVICES = '1'
$env:FLEET_SPOKEN_WHISPER_BIN = 'C:\absolute\path\whisper-server.exe'
$env:FLEET_SPOKEN_WHISPER_MODEL = 'C:\absolute\path\ggml-base.en.bin'
# Optional: include authenticated Kokoro output.
$env:FLEET_SPOKEN_KOKORO = '1'
$env:FLEET_SPOKEN_KOKORO_PYTHON = '/absolute/linux/kokoro-venv/bin/python'
$env:FLEET_SPOKEN_KOKORO_MODELS = '/absolute/linux/kokoro-models'
powershell -NoProfile -ExecutionPolicy Bypass -File infra/hosted-spoken-edit-check/run.ps1
```

Ports 8080 and 8880 must be free when the respective temporary services are
selected. The test verifies the pinned Whisper server and model hashes, binds
only loopback, disables child output and has bounded process guards. Kokoro
verifies its own model hashes and uses its local-only runtime. The wrapper
stops its own children; verify the ports are free after any interrupted run.
Set `FLEET_SPOKEN_KOKORO=0` to omit speech output. Alternatively, if the
operator independently manages a **verified loopback-only** Whisper (and
optional Kokoro) instance with audio/transcript logging disabled, omit
`FLEET_SPOKEN_START_SERVICES`; the fixture will not stop those services.

Run the target-validation unit test without audio or local services with:

```sh
node --test infra/hosted-spoken-edit-check/run.test.cjs
```

The rehearsal's local synthetic identities and scripted agents are not real
Cloudflare, production authentication, coding-provider, phone, headset,
network or deployment validation. Recognition can vary by machine and model;
a rejected or misrecognized target fails closed before an edit is dispatched.

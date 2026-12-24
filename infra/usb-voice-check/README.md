# Single-turn USB voice fixture

This local development fixture is separate from Fleet's production voice and
sign-in paths. It simulates an owner-approved pairing and uses the real Fleet
voice command router, paired broker, SDK agent and Linux reference note
provider. It never launches LiveKit or a model. The note provider creates
and removes a disposable Linux temporary directory; it does not run shell
commands or modify a real project.

Prerequisites: Node 22 and workspace dependencies on Windows; WSL with a
Linux Node 22 executable; and an independently started whisper.cpp inference
server at `http://127.0.0.1:8080/inference`. The existing Fleet transcriber
sends WAV in memory to that loopback server. Build first:

```powershell
pnpm exec tsc -b apps/control
$env:FLEET_USB_LINUX_NODE = '/absolute/linux/path/to/node'
$bytes = [System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
$env:FLEET_USB_TEST_SECRET = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
node infra/usb-voice-check/bridge.cjs
```

The bridge listens only on `127.0.0.1:3219` (override with
`FLEET_USB_TEST_PORT`). The test phone must use an explicitly configured USB
reverse tunnel. Supply the same fresh per-run secret privately to the test
client; do not print or store it. Authenticated `GET /ready` checks the reference worker and local Whisper without consuming a turn, returning `{ "ready": true }` only while both are available. The default permits one `POST /turn` request,
with `Authorization: Bearer <secret>`, `Content-Type:
application/octet-stream`, and at most 480,000 bytes (15 seconds) of little
endian 16 kHz mono PCM16. The response is JSON `{ "text": "..." }`. Audio is
held in memory and is never saved or logged. A second authorized request is
rejected. Set `FLEET_USB_MAX_TURNS=3` before launching to permit up to three separate, sequential, manually submitted turns; the default remains one and the maximum is three. The bridge never retries a turn. It prints only fixed `ready`, `not ready`, `received`, `reference note success`, `status success`, `status command`, `note command`, `command rejected`, `transcription failed`, or `failed` outcome markers, and no audio or transcript. The bridge stops after the final turn’s speech grace period or after 15 minutes. Stop its separately managed inference server after
use, and remove the USB reverse tunnel.

After tapping, say **“check status”** or **“take a note.”** Either phrase may optionally begin with “Fleet,” including a repeated wake word. The fixture adds brief in-memory silence around captured PCM to help local transcription handle short turns. Polite read-only status phrases and an exact “session notes on paired” status query are also accepted. The note command sends the fixed disposable note “remember the login form”; arbitrary spoken instructions are not forwarded.
The expected returned text is **“Saved the test note.”** A successful fixture turn demonstrates only this synthetic
session; it does not establish production identity, headset routing, live
provider access, or deployment readiness. Never use a production credential
or real user data with this fixture.

The no-listener handler tests run with `node --test
infra/usb-voice-check/bridge.test.cjs` after the build.

Optional synthesized replies use authenticated `POST /speech` with JSON
`{ "text": "..." }` and the same bearer secret. They use the same fixed
loopback engine and bounds as [Fleet's private speech proxy](../../docs/VOICE-SERVICE.md#optional-private-speech-output),
are independent of the manual-turn quota, and return `audio/wav`. Enable with
`FLEET_LOCAL_SPEECH=1`; otherwise clients should use local offline TTS. After
the final manual turn, the bridge preserves readiness for a short grace period
so that its reply can be synthesized; it does not admit another turn.

## Optional second synthetic voice

With local Whisper running and Microsoft David Desktop installed, run
`powershell -NoProfile -ExecutionPolicy Bypass -File infra/usb-voice-check/second-voice.ps1`.
It synthesizes the fixed repeated-wake status phrase into an in-memory stream
and sends it only to loopback Whisper; it never opens a microphone, saves
audio or prints the transcript. This single synthetic voice/phrase is not a
real-device or general accuracy test.

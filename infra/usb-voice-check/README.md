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

## Optional Windows local launcher

On a trusted Windows PC with PowerShell 7, Node 22, WSL, a built checkout and previously installed local models, the launcher starts the three local services for one bounded session. It does not install or download anything, access a phone, configure USB, launch LiveKit or change firewall settings. Supply your own existing paths in one command (these examples are placeholders):

```powershell
pwsh -NoProfile -File infra/usb-voice-check/launch.ps1 -Workspace 'C:\path\to\checkout' -Whisper 'C:\path\to\whisper-server.exe' -Model 'C:\path\to\ggml-base.en.bin' -LinuxNode '/absolute/path/to/node' -Python '/absolute/path/to/kokoro-python' -Models '/absolute/path/to/kokoro-models' -Handoff 'C:\path\to\new-private-handoff'
```

The launcher accepts only the tested Whisper executable SHA-256 `214418f6705775f8a10fa21f9e4c76f1cd64b3446253cb4d6d9ce0d7c54e9292` and the pinned base.en model; use the verified existing build. Kokoro verifies its model hashes itself. Use the default WSL distribution containing the configured Linux paths. Build the checkout first with `pnpm exec tsc -b apps/control`; dependencies must already be installed. The Handoff path must be a new local directory. Its owner-only ACL is set before the temporary `secret.txt` is created; the file is deleted when the launcher closes, including abrupt process termination. Pass the credential privately to the explicitly configured test client as described above; do not print it or place it in command history. Windows administrators and other processes under the same user are within this local trust boundary.

It refuses occupied loopback ports 8080, 8880 or 3219; it does not stop pre-existing services. The bridge accepts at most three manual turns and runs for at most 15 minutes. Press Ctrl+C to stop; a Windows kill-on-close job and a bounded Linux supervisor also clean up children if the launcher exits unexpectedly. The secret file uses delete-on-close. An abrupt termination can leave an empty handoff directory; inspect and remove that empty directory before reusing its path. Windows and WSL loopback forwarding must work for this fixture; it is not a production deployment or proof of phone, identity, Bluetooth or provider readiness. The launcher prints fixed status messages only and discards service output, audio and transcripts.

The launcher tests run without model services: `node --test infra/usb-voice-check/launch.test.cjs`.

## Optional second synthetic voice

With local Whisper running and Microsoft David Desktop installed, run
`powershell -NoProfile -ExecutionPolicy Bypass -File infra/usb-voice-check/second-voice.ps1`.
It synthesizes the fixed repeated-wake status phrase into an in-memory stream
and sends it only to loopback Whisper; it never opens a microphone, saves
audio or prints the transcript. This single synthetic voice/phrase is not a
real-device or general accuracy test.

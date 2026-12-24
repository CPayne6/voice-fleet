# Voice service

## Local audio integration test

From the repository root in Windows PowerShell, run `./infra/voice-check/prepare.ps1` with FFmpeg and Microsoft Zira Desktop installed. It checks hashes for the pinned LiveKit and whisper.cpp downloads and model, then writes synthetic speech in ignored project storage. No microphone or speaker is opened.

Run `pnpm test:rtc`. The check requires free loopback ports 8080 and 17880 and a private IPv4 interface for WebRTC media on UDP 17882. It uses ephemeral credentials, embedded Postgres and two disposable file-check workers. Regenerate the speech fixtures with the preparation script after updating. The test checks recognition, wake phrase handling, playback interruption, two simultaneous tasks, a correction to task one only and both completion replies. The printed timings measure commit to returned text, excluding phone playback and external network latency.

To compare CPU settings, use `$env:FLEET_TEST_THREADS='6'` before running the test. Set `FLEET_WHISPER_THREADS` in the server environment to configure production separately. Start with the default of four and measure under concurrent build load.

The synthetic fixture waits 150 ms before sending the commit packet so media can arrive. That gap is excluded from Send-to-response timings.

## Production session

PostgreSQL assigns a permanent number to each task. Numbers can have gaps. When several tasks are active, say “Fleet, tell task two, check the login form”. A single unnamed correction is accepted only if exactly one queued or running job is available. A task remains queued if the standalone runner is absent. The runner refreshes its registration every ten seconds and the API treats a registration older than thirty seconds as offline.

Completion announcements use recorded patch and check evidence. Provider logs and generated code stay out of the audio channel.

The server keeps 200 ms of pre-roll for quiet initial consonants and starts inference only after Send. Silence, loss of the room and timeout release no commands. Automatic endpointing remains a research topic.

Browser dictation under **More tools** fills an editable command draft and stops listening. Review the text and select **Send** to submit it.

The production API authenticates the owner at `POST /api/voice/token`, joins a private room as the [LiveKit Node](https://github.com/livekit/node-sdks) agent and returns a short-lived phone credential. The voice service runs inside the control process and uses the same job store. The data channel accepts explicit Send requests, readiness probes, and snooze or digest controls. The server transcribes microphone audio. Spoken commands cannot approve destructive work.

After [Android setup](NATIVE.md), start a call from Headset. Try “Fleet, queue a job to fix the failing tests”, “Fleet, check status”, and “Fleet, tell the agent to focus on login”. With multiple active jobs, use “Fleet, tell task 2 to check the mobile layout”. Use the numbers returned by voice status. “Fleet, digest mode”, “Fleet, what finished?”, “Fleet, live mode” and “Fleet, snooze updates” control spoken notifications. Use **Send** in Headset or the Android notification after each command. The notification has a separate **Stop speech** action. Android media button routing still needs hardware validation.

Set `FLEET_LOCAL_STT=1` to subscribe to audio tracks from `phone-` participants. Audio is resampled to 16 kHz mono and buffered with up to one second of lead-in for a manual turn of up to sixty seconds. An explicit Send releases that buffer to the local whisper.cpp HTTP endpoint at `http://127.0.0.1:8080/inference`. After Send, read-only status, session discovery, digest and stop-speaking requests can omit the wake phrase. Changes still require the configured `FLEET_WAKE_PHRASE` (default `Fleet`), either in the same turn or as a bare phrase followed within eight seconds by the command. `tell the agent <message>` sends an instruction only if exactly one job is queued or running. Room membership must still be restricted: identity prefixes alone do not authenticate participants. Responses use targeted UTF-8 JSON `{"type":"response","text":"..."}` for phone-side speech synthesis. This path requires a separately running local whisper.cpp server; no audio is sent to a cloud transcription provider. Silence, unclear or ambiguous speech, and unsupported approval requests receive distinct repair prompts. Repeated failed attempts receive more specific guidance; no unclear request is dispatched. This follows the principles in [Google’s conversation error guidance](https://developers.google.com/assistant/conversation-design/errors) and [OpenAI’s voice prompting guidance](https://developers.openai.com/api/docs/guides/voice-prompting) without adding a model to this path.

## Compare local speech engines

Run the Windows speech preparation above, then run these commands from the repository root. Use a free loopback port 8080. To repeat on Linux, copy only the generated PCM files and Whisper model into `artifacts/rtc-check`, install the same Node binding on Linux and set `WHISPER_SERVER` to the absolute path of the local whisper.cpp server executable.

```sh
pnpm build
node infra/voice-check/prepare-asr.cjs
npm install --prefix artifacts/asr --ignore-scripts --no-audit --no-fund --save-exact sherpa-onnx-node@2.0.4
node infra/voice-check/compare.cjs
node infra/voice-check/compare.cjs --fp32
```

The benchmark uses [sherpa-onnx streaming Zipformer](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/online-transducer/zipformer-transducer-models.html) English 20M and whisper.cpp base.en. It feeds each engine six generated commands with 200 ms pre-roll, then repeats with deterministic white noise at 10 dB signal-to-noise ratio. A missing wake phrase or unsupported command is a miss. A different parsed action, goal or target is incorrect. No command is executed. Inspect `artifacts/asr/results-int8.json` and `results-fp32.json` for transcripts and timings.

On the Windows development machine, Whisper parsed six clean commands and one noisy command. Both Zipformer variants missed the wake phrase on all twelve clips. The streaming engine processes 20 ms chunks without pacing and flushes with synthetic silence. Whisper processes a full clip over localhost HTTP. Times measure local processing, including different transport and thread settings. They exclude real-time endpointing, cellular transport and Bluetooth playback. Keep Whisper as the default pending home server and headset measurements.

For a longer wake phrase set `FLEET_WAKE_PHRASE="Echo Fleet"` in the Compose environment and recreate the voice service. The default stays `Fleet`. Regenerate fixtures with `infra/voice-check/prepare.ps1`, then use `node infra/voice-check/compare.cjs --echo` or set `FLEET_TEST_ECHO=1` for the WebRTC fixture. In one synthetic 10 dB noise run Whisper matched five of six Echo Fleet commands and one of six Fleet commands. Both matched six of six clean commands. These small samples do not predict headset accuracy.

Say "Fleet, list projects" or "Fleet, what projects are available?" to hear up to five validated configured aliases and whether more exist. The default project is also available as a selection. This lists API configuration only; it does not check repository connectivity or runner availability and does not create a job.

Named-project requests accept “queue a job to fix the login form on project atlas” and “tell project atlas to fix login.” The server validates aliases against configured projects; a project follow-up targets an eligible task only when the server can resolve it unambiguously. The browser command bar directs named-project requests to the native headset call rather than choosing a task itself.

In the native call, �check status� identifies up to five active task numbers and their configured project aliases (or the default project), and gives the total when more are active. Numbered status also identifies the project when available. These responses do not read task goals or logs aloud.

Hosted voice **check status** lists the current owner�s paired session aliases and gives the phrase for checking one session; numbered global-job status is unavailable in hosted mode. Local connector completion events carry only fixed check outcomes. Proactive speech and digests use the alias and those fixed outcomes, never provider prose, source, paths or logs. A snooze defers routine updates; an explicit digest can still retrieve them. Previously supported explicitly requested, opt-in shared responses remain available for session status and replies.

## Optional private speech output

By default Fleet does not synthesize speech on the server. To enable the
optional path, set `FLEET_LOCAL_SPEECH=1` for control and run a separately
managed, trusted speech engine on **127.0.0.1:8880 in the same network
namespace**. Fleet uses only `POST /synthesize` at that fixed loopback address;
there is no caller-configurable engine URL. Do not expose the engine as a
public listener. Configure the engine to avoid writing or logging text and
audio. The engine's deployment and model licensing remain the operator's
responsibility.

Authenticated owners may send same-origin JSON `{ "text": "..." }` to
`POST /api/voice/speech`. Fleet accepts at most 500 Unicode code points,
limits owners to 20 requests per minute and three concurrent requests per
process, and enforces a 30-second deadline. It validates the complete result
as mono PCM16 WAV at 24 kHz, capped at 1.5 MiB, before returning `audio/wav`
with no-store headers. Disconnection aborts the upstream request; the engine
may not be able to interrupt work already in progress. Unavailable, rejected,
timed-out, or invalid synthesis returns a generic error so clients can use
their local offline voice. Input text and output audio are not stored or logged
by the Fleet proxy.

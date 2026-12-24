# Voice design and evidence

Reviewed **2026-12-24**. This document describes measured local results and
remaining limits; it does not claim production or cross-device validation.

## Implementation and evidence

| Area | Current implementation | Evidence and limits |
| --- | --- | --- |
| Deliberate input | Authenticated phone audio is buffered until the user selects Send. Manual capture keeps up to one second of lead-in, quiet beginnings and pauses; an overlong turn is discarded. | Automated `apps/voice/src/audio-turn.test.ts` and `manual-command.test.ts` use synthetic sample buffers. They do not establish microphone quality across devices. |
| Read-only speech | After Send, exact supported status, session status, digest and stop phrases can omit the wake phrase. Polite paraphrases use an explicit allowlist. Session and connector names remain exact. | `manual-replay.test.ts` simulates timed transcripts, silence/noise labels and ambiguity. These are text simulations, not acoustic-noise measurements. |
| Changes and approvals | Mutations still require the configured wake phrase and existing authorization. Unsupported approval requests are never inferred. Unknown or ambiguous speech is not dispatched. | Focused tests check missing/expired wake, repeated wake, ambiguous selectors and no write on uncertainty. Authorization and provider acceptance still need their own integration checks. |
| Repair | Silence, unclear input, ambiguous selection, unsupported approvals and local STT failure have distinct responses. Repeated uncertainty gets more specific guidance. | The design follows [Google’s error guidance](https://developers.google.com/assistant/conversation-design/errors) and the uncertainty and exact-entity guidance in [OpenAI’s voice prompting guide](https://developers.openai.com/api/docs/guides/voice-prompting). This path does not call an OpenAI model. |
| Turn timing | The production path uses manual Send, not a LiveKit Agents turn detector. The USB fixture adds brief in-memory silence around captured PCM. | [LiveKit’s turn-tuning guidance](https://docs.livekit.io/agents/logic/turns/tuning/) describes the pause/latency tradeoff; its automatic endpointing defaults are not claims about Fleet. Natural pauses and interruptions still need device testing. |
| Local STT | whisper.cpp receives bounded in-memory 16 kHz mono WAV through loopback. No transcript or audio is intentionally logged by Fleet. | On Windows, an existing synthetic status sample was recognized with 2.00 s and 2.52 s of input, not with the first 1.00 s alone. This is one sample, not an accuracy study. [whisper.cpp server documentation](https://github.com/ggml-org/whisper.cpp/blob/master/examples/server/README.md) describes `/inference` and optional conversion. |
| Private speech output | The optional authenticated proxy checks 24 kHz mono PCM16 WAV and falls back on the phone when unavailable. The engine is separately managed on loopback. | On one Intel i7-13700K WSL CPU run with four PyTorch threads, Kokoro-82M v1.0 `af_heart` took 5.26 s to load and warm four fixed phrases. Cached `Listening.` returned in 0.0008 s for 1.525 s audio; two uncached samples took 0.344 s for 1.875 s audio and 1.341 s for 7.125 s audio. These are single synthetic local measurements, excluding STT, network, phone and playback; they are not latency guarantees. The [Kokoro model card](https://huggingface.co/hexgrad/Kokoro-82M) describes the model and license. |
| Android route | The client checks the actual Bluetooth route and stops playback on interruption or owner/route changes. [Android’s AudioTrack documentation](https://developer.android.com/reference/android/media/AudioTrack#getRoutedDevice()) notes route queries are meaningful while playing. | On a Galaxy Z Flip7 with Sony WF-1000XM6, a user-operated USB fixture produced a successful status marker after an earlier rejected turn; the user reported hearing a reply. Audio and transcript were not inspected. Production LiveKit, natural-speech playback and end-to-end latency on hardware remain unverified. |

## Reproduce safely

Run `pnpm build` followed by `node --test apps/voice/dist/manual-replay.test.js
apps/voice/dist/manual-command.test.js apps/voice/dist/audio-turn.test.js`.
The tests use local text and sample buffers only. The optional
[USB fixture](../infra/usb-voice-check/README.md) uses a disposable reference
agent and never requires a real provider. Its physical microphone step requires
an explicit user action and must not be treated as an unattended test.

No test above proves that a live provider atomically accepts writes, that a
network delivery was heard, or that a particular headset will route correctly.
Clipped beginnings before a microphone becomes active cannot be recovered by
server buffering. Confirm the input route is ready before speaking; wait for
it, speak, pause, then Send. Noise, accents, quiet speech, interruption and
speech synthesis quality require broader, consent-based device evaluation.

## Earlier research (historical)

The following prior review is retained for its source context and experiment plan. Its revision-specific implementation details and proposed experiments describe that earlier review, not the current matrix above.

### Voice recognition and response time

The MVP requires explicit Send. Automatic endpointing and Smart Turn below are deferred research for offline evaluation.

**First experiment.** Keep LiveKit and Android offline playback. Compare the existing voice detector with a local speech detector on the same command audio. Measure how often Fleet gets the wake phrase, action and exact session right. Then shorten the wait for a complete status question. A fast response to the wrong session is a failure.

### What public evidence supports

| Evidence | What we can conclude |
| --- | --- |
| [LiveKit engineer Jesse Hall's infrastructure talk](https://gitnation.com/contents/open-source-voice-ai-how-we-built-chatgpts-voice-mode-infrastructure-3404) | Hall describes WebRTC and LiveKit in ChatGPT Voice delivery. This is a vendor account of the transport, with no reproducible specification for the current recognizer or end-of-turn policy. |
| [Ars Technica's review of public demonstrations](https://arstechnica.com/information-technology/2024/07/when-counting-quickly-openais-new-voice-mode-stops-to-catch-its-breath/) | The examples show expressive audio output. They do not measure speech recognition accuracy, user-to-earbud latency or how the system decides someone has finished speaking. |
| [A pause interrupted mid-question](https://www.reddit.com/r/ChatGPT/comments/1qwz6ud/advanced_voice_mode_doesnt_let_me_take_my_time_in/) and [a community report of substituted words and disconnects](https://community.openai.com/t/chatgpt-voice-mode-broken-two-weeks-intermittent-disconnects-invented-transcriptions-account-specific-on-plus/1407947) | These are individual reports. Turn timing, recognition errors and reconnect behavior deserve separate tests. The anecdotes establish no incidence rate or cause. |
| [Public coverage of an alleged Advanced Voice prompt leak](https://en.kocpc.com.tw/archives/8195) | The reported output is unverified. Even an authentic instruction string would not reveal the acoustic model, audio processing, endpoint thresholds or production latency. |

The sources do not establish which speech model, noise filter or turn detector currently runs in ChatGPT. Fleet should evaluate the public implementations below on its own workload. No model or service was run for this review.

### Where Fleet spends time

At revision `f8359c7`, the [segmenter](../apps/voice/src/audio.ts) uses 16 kHz mono input, a fixed RMS threshold of 500 and 200 ms of pre-roll. In hands-free mode the [voice service](../apps/voice/src/index.ts) can start a speculative Whisper request after 150 ms of quiet. More speech invalidates its result. This does not cancel inference already consuming CPU. The normal silence path still waits for 500 ms before routing. If the detector tracks the true end of speech accurately, that wait alone uses the entire target before the reply reaches [Android speech playback](../infra/android/FleetCall.kt).

Tap mode skips that wait and starts recognition after the tap. Compare these paths separately. With accurate endpoints, an illustrative 250 ms hands-free wait leaves less than 250 ms for remaining recognition, network transit in both directions, routing, synthesis and Bluetooth playback. This is a budget to test, not a measured result.

### Experiments in order

1. **Detect speech reliably.** Compare the RMS baseline with [Silero VAD](https://github.com/snakers4/silero-vad) at 16 kHz. Preserve pre-roll, stream state per participant and reset on reconnect. Test quiet initial consonants, fan noise, music and game dialogue. Include pure silence and non-speech because [whisper.cpp issue 1724](https://github.com/ggml-org/whisper.cpp/issues/1724) reports spurious text on silence. A speech detector still admits other people speaking. Keep the wake gate and exact routing checks.
2. **Improve name recognition.** Compare [the deployed base.en configuration](../compose.voice.yaml) with a streaming English [sherpa-onnx transducer](https://github.com/k2-fsa/sherpa-onnx/blob/master/python-api-examples/online-decode-files.py). Test the same decoder with and without a small alias vocabulary using [modified beam search and hotwords](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/python/sherpa_onnx/online_recognizer.py). Include absent aliases and similar names to detect bias toward a valid but unintended target. Treat ambiguous matches as requests for clarification. Never use nearest-name matching to choose an agent.
3. **Test shorter turns safely.** In shadow mode compare 250, 350 and 500 ms of quiet for complete, read-only questions. Test pauses before a project qualifier and corrections such as “check session Atlas … actually, Atlas two.” Compare [Smart Turn](https://github.com/pipecat-ai/smart-turn) on short turns if simple timing clips speech. Its documented input spans up to eight seconds. Keep the conservative path for longer turns and actions. Discard stale previews. Only a finalized turn may reach the router. Keep approvals in the authenticated interface.

### Decision criteria

Start with generated speech and a disconnected command sink. Give each case an expected action, exact target or required rejection. Include missing wake words, invalid names, overlapping speech, natural hesitation and duplicate delivery after reconnect. Compare variants on identical samples with the server idle and with two builds running. Following the separation of turn completion and interruption in [TurnBench](https://github.com/SesameAILabs/turnbench), report premature cutoffs and failed interruptions separately.

Report counts and denominators for correct action plus target, missed commands, false wakes, clarification requests and wrong-target commands. Reject any candidate that dispatches a wrong-target command in the test set. Zero observed errors still leaves uncertainty. Preserve a held-out set of speakers and names.

For eventual authorized device trials, measure from the actual end of speech or tap to the first meaningful audible reply. Use synchronized physical timing for the final measurement. Server logs and Android speech callbacks can isolate delays but omit some playback time. Report median and p95 separately by mode, Wi-Fi or cellular, and server load. Count missing replies and timeouts separately. Earcons do not qualify. The locked-phone Sony WF-1000XM6 target of under 500 ms p95 remains unverified.

## Local short-speech comparison, 2026-12-24

An opt-in [local evaluation](../infra/short-speech-check/README.md) compared
raw generated fixture PCM with the current padded explicit-Send path using
local whisper.cpp and Fleet's command normalization. On this machine, one
run of two phrases from the same generated voice produced the exact intended
safe route in **11/12 before** and **12/12 after**. The difference was the
intentionally no-wake read-only status after explicit Send; the old wake gate
declined it. Normalized literal words matched **6/11** in each path; steering
task number and instruction still matched on the five steering variants.
The clipped steering negative produced no command in both paths.

Conditions were original, quiet, added silence, a low residual bed derived
from the generated clip, a long pause, the fixture-specific no-wake read,
and the clipped mutation negative. The background bed is not real-world
noise, and one voice and two phrases are not an accuracy study. The test
writes no audio or transcript and does not execute the parsed requests.
These results do not establish hardware, acoustic or production performance.

## Post-Send tail experiment, 2026-12-24

A separate opt-in [latency experiment](../infra/short-speech-check/README.md#post-send-tail-experiment)
compared unmodified generated PCM with a candidate that removes only exact
zero-valued trailing samples while retaining 500 ms of tail. It was not
connected to production and never transcribed before Send. Three paired warm
requests per case used the same two generated phrases and local Whisper;
the execution order alternated. Median wall times include local WAV encoding,
loopback HTTP and inference, but exclude capture, routing, synthesis and playback.

| Synthetic condition | Baseline median | Candidate median |
| --- | ---: | ---: |
| status, original | 474 ms | 474 ms |
| status, added 3-second zero tail | 503 ms | 491 ms |
| status, interior pause and added tail | 715 ms | 649 ms |
| task-one steering, original | 670 ms | 685 ms |
| task-one steering, added tail | 512 ms | 510 ms |
| task-one steering, interior pause and tail | 511 ms | 514 ms |
| clipped steering negative with tail | 493 ms | 491 ms |

Every pair retained the expected exact safe route; the six positive cases
also produced the same normalized words in both paths in all three trials.
The clipped mutation produced no command. Unit checks verify that the
candidate preserves even a single nonzero sample and does not remove an
interior pause. Improvements were inconsistent and small relative to timing
variation in this limited run, so **the candidate was not enabled in
production**. Three repetitions and two phrases do not establish latency or
recognition performance for real microphones, speech endings or background
noise. Do not generalize these results to nonzero acoustic silence.

A separate interruption review found that local playback interruption did not
clear the server's buffered pre-interruption audio. The server now accepts an
explicit `reset` data packet only from the current authorized phone participant;
it clears the buffer and wake state and aborts in-flight transcription. A
reset does not send a new transcription or undo work already accepted by a
provider. The Android sender is integrated separately.

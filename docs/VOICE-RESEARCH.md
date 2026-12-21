# Voice recognition and response time

The MVP requires explicit Send. Automatic endpointing and Smart Turn below are deferred research for offline evaluation.

**First experiment.** Keep LiveKit and Android offline playback. Compare the existing voice detector with a local speech detector on the same command audio. Measure how often Fleet gets the wake phrase, action and exact session right. Then shorten the wait for a complete status question. A fast response to the wrong session is a failure.

## What public evidence supports

| Evidence | What we can conclude |
| --- | --- |
| [LiveKit engineer Jesse Hall's infrastructure talk](https://gitnation.com/contents/open-source-voice-ai-how-we-built-chatgpts-voice-mode-infrastructure-3404) | Hall describes WebRTC and LiveKit in ChatGPT Voice delivery. This is a vendor account of the transport, with no reproducible specification for the current recognizer or end-of-turn policy. |
| [Ars Technica's review of public demonstrations](https://arstechnica.com/information-technology/2024/07/when-counting-quickly-openais-new-voice-mode-stops-to-catch-its-breath/) | The examples show expressive audio output. They do not measure speech recognition accuracy, user-to-earbud latency or how the system decides someone has finished speaking. |
| [A pause interrupted mid-question](https://www.reddit.com/r/ChatGPT/comments/1qwz6ud/advanced_voice_mode_doesnt_let_me_take_my_time_in/) and [a community report of substituted words and disconnects](https://community.openai.com/t/chatgpt-voice-mode-broken-two-weeks-intermittent-disconnects-invented-transcriptions-account-specific-on-plus/1407947) | These are individual reports. Turn timing, recognition errors and reconnect behavior deserve separate tests. The anecdotes establish no incidence rate or cause. |
| [Public coverage of an alleged Advanced Voice prompt leak](https://en.kocpc.com.tw/archives/8195) | The reported output is unverified. Even an authentic instruction string would not reveal the acoustic model, audio processing, endpoint thresholds or production latency. |

The sources do not establish which speech model, noise filter or turn detector currently runs in ChatGPT. Fleet should evaluate the public implementations below on its own workload. No model or service was run for this review.

## Where Fleet spends time

At revision `f8359c7`, the [segmenter](../apps/voice/src/audio.ts) uses 16 kHz mono input, a fixed RMS threshold of 500 and 200 ms of pre-roll. In hands-free mode the [voice service](../apps/voice/src/index.ts) can start a speculative Whisper request after 150 ms of quiet. More speech invalidates its result. This does not cancel inference already consuming CPU. The normal silence path still waits for 500 ms before routing. If the detector tracks the true end of speech accurately, that wait alone uses the entire target before the reply reaches [Android speech playback](../infra/android/FleetCall.kt).

Tap mode skips that wait and starts recognition after the tap. Compare these paths separately. With accurate endpoints, an illustrative 250 ms hands-free wait leaves less than 250 ms for remaining recognition, network transit in both directions, routing, synthesis and Bluetooth playback. This is a budget to test, not a measured result.

## Experiments in order

1. **Detect speech reliably.** Compare the RMS baseline with [Silero VAD](https://github.com/snakers4/silero-vad) at 16 kHz. Preserve pre-roll, stream state per participant and reset on reconnect. Test quiet initial consonants, fan noise, music and game dialogue. Include pure silence and non-speech because [whisper.cpp issue 1724](https://github.com/ggml-org/whisper.cpp/issues/1724) reports spurious text on silence. A speech detector still admits other people speaking. Keep the wake gate and exact routing checks.
2. **Improve name recognition.** Compare [the deployed base.en configuration](../compose.voice.yaml) with a streaming English [sherpa-onnx transducer](https://github.com/k2-fsa/sherpa-onnx/blob/master/python-api-examples/online-decode-files.py). Test the same decoder with and without a small alias vocabulary using [modified beam search and hotwords](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/python/sherpa_onnx/online_recognizer.py). Include absent aliases and similar names to detect bias toward a valid but unintended target. Treat ambiguous matches as requests for clarification. Never use nearest-name matching to choose an agent.
3. **Test shorter turns safely.** In shadow mode compare 250, 350 and 500 ms of quiet for complete, read-only questions. Test pauses before a project qualifier and corrections such as “check session Atlas … actually, Atlas two.” Compare [Smart Turn](https://github.com/pipecat-ai/smart-turn) on short turns if simple timing clips speech. Its documented input spans up to eight seconds. Keep the conservative path for longer turns and actions. Discard stale previews. Only a finalized turn may reach the router. Keep approvals in the authenticated interface.

## Decision criteria

Start with generated speech and a disconnected command sink. Give each case an expected action, exact target or required rejection. Include missing wake words, invalid names, overlapping speech, natural hesitation and duplicate delivery after reconnect. Compare variants on identical samples with the server idle and with two builds running. Following the separation of turn completion and interruption in [TurnBench](https://github.com/SesameAILabs/turnbench), report premature cutoffs and failed interruptions separately.

Report counts and denominators for correct action plus target, missed commands, false wakes, clarification requests and wrong-target commands. Reject any candidate that dispatches a wrong-target command in the test set. Zero observed errors still leaves uncertainty. Preserve a held-out set of speakers and names.

For eventual authorized device trials, measure from the actual end of speech or tap to the first meaningful audible reply. Use synchronized physical timing for the final measurement. Server logs and Android speech callbacks can isolate delays but omit some playback time. Report median and p95 separately by mode, Wi-Fi or cellular, and server load. Count missing replies and timeouts separately. Earcons do not qualify. The locked-phone Sony WF-1000XM6 target of under 500 ms p95 remains unverified.

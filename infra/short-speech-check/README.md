# Local short-speech evaluation

This opt-in check uses **existing generated** `status.pcm` and `steer.pcm`
fixtures, local Whisper, and Fleet's real command normalization. It never
opens a microphone, dispatches a command, saves audio or logs transcripts.
Only fixed case names and pass/fail counts are printed.

With workspace dependencies installed, build and run a locally managed
whisper.cpp server at `127.0.0.1:8080`. Then from the repository root:

```sh
pnpm exec tsc -b apps/voice
node --test infra/short-speech-check/evaluate.test.cjs
node infra/short-speech-check/evaluate.cjs /absolute/path/to/generated-fixtures
```

The directory must contain the 16 kHz mono PCM16 little-endian files produced
by the existing voice-check preparation, named `status.pcm` and `steer.pcm`.
Do not supply user recordings. Transformations remain in memory: original,
0.35 gain, added leading/trailing silence, a 1.5-second pause at a low-energy
point, and a low residual bed made by repeating and scaling the first 100 ms
of the existing generated status fixture. That bed is **not** a realistic
ambient-noise corpus. One fixture-specific cut removes the status wake word;
another clips the steering prefix as a negative case.

The “before” comparison uses raw transformed PCM, the prior wake gate and the
shared parser. “After” adds 300 ms of silence on each side and uses the manual
Send normalizer and the same parser. This does not reproduce old microphone
capture or compare VAD thresholds. Route scoring checks the exact status or
task number and steering message without dispatching it; the clipped mutation
must produce no command. Literal word scoring lowercases and removes punctuation
but does not equate number words with digits. In the deliberate no-wake status
case, a before-route failure is the old gate correctly declining the request,
while the after path intentionally permits that read-only request after Send.

These are deterministic edits to only two phrases from one generated voice.
The single-run counts cannot establish general ASR accuracy, safety rates,
real-room noise performance, latency, or device quality. Changing the input,
model, platform or decoding settings can change outcomes.

## Post-Send tail experiment

With the same generated fixtures and local Whisper, the following optional
command compares the untrimmed input against an **experimental, unshipped**
exact-zero-tail candidate after an initial warmup:

```sh
node --test infra/short-speech-check/latency.test.cjs
node infra/short-speech-check/latency.cjs /absolute/path/to/generated-fixtures
```

It runs three paired warm requests per case and prints only fixed case labels,
median timings and pass/fail comparisons. It checks the normalized recognized
words and exact safe route, without dispatching a command or writing audio or
transcripts. It does not test capture before Send. A recorded local run found no
consistent benefit, so the candidate is not wired into Fleet's live path.

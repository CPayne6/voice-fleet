# Optional synthetic paired-command check

On Windows, this check writes synthesized speech to temporary WAV files and transcribes it using the local whisper.cpp CLI. It does not play sound, open a microphone, start a server, connect to LiveKit, or contact a provider. It runs the transcripts through the production command handler and paired-session resolver with a fake connector; it is not a physical headset or full voice-call test.

Install workspace dependencies and build the production modules, then point to the existing verified whisper.cpp b5907 release and base.en model prepared by `infra/voice-check/prepare.ps1`:

```powershell
pnpm install --frozen-lockfile
pnpm exec tsc -b packages/fleet apps/voice apps/control
$env:FLEET_WHISPER_CLI = (Resolve-Path artifacts/rtc-check/Release/whisper-cli.exe).Path
$env:FLEET_WHISPER_MODEL = (Resolve-Path artifacts/rtc-check/ggml-base.en.bin).Path
node infra/synthetic-speech/check.cjs
```

The existing preparation script downloads fixtures; the check itself does not. It requires the installed Microsoft Zira Desktop voice, 16 kHz mono WAV output, CLI SHA-256 `5d6dfed3346283b7deda6059540903c9fcffb438bdb9691dbbef8703215e74ab` and model SHA-256 `a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002`. Keep the CLI's release DLLs beside it. Temporary WAV and transcript files are deleted afterward.

The check prints actual transcripts and asserts a targeted instruction, status, interrupt, digest, and rejection of an unknown target with no extra send. Recognition varies: in a local trial Zira passed all five; Microsoft David Desktop rendered “on paired” as “unpaired” for the instruction. This synthetic result does not establish recognition accuracy for a person, device, background noise, or live media path.

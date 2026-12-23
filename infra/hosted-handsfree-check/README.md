# Hosted hands-free transcript acceptance

On Linux with Node 22, pnpm, npm, Git, tar and OpenSSL, install dependencies, build and run:

```sh
pnpm install --frozen-lockfile
pnpm build
node infra/hosted-handsfree-check/run.cjs
```

The opt-in fixture packs the real connector, creates two disposable Git repositories, starts the hosted HTTP routes on loopback with temporary TLS and PGlite, and uses scripted Claude and Codex stand-ins. It submits simulated transcripts through the real wake-phrase gate, command handler and hosted broker. It checks exact session targeting and status, a stop-speaking callback, fixed per-session proactive completion and failure messages, duplicate suppression, snooze and digest headset data controls, owner isolation, local corrections, ambiguity, read-only denial and revocation. It cleans up its temporary state; it is not a CI gate.

This is **transcript and control simulation**. A fake room captures addressed data packets; no audio is generated or played, and no LiveKit server, microphone, headset or phone is used. The Linux test environment did not have a local speech generator or Whisper server available, so the fixture does not claim media or transcription coverage. It makes no live provider calls and does not validate a deployed database, real access service or mobile transport.

## Physical locked-phone check

With an operator-configured hosted service, an approved paired agent and a signed-in phone, first confirm the expected headset is connected and both microphone and output work. Start Fleet voice and verify it reports ready; lock the phone. Using the configured wake phrase, ask to check the exact paired session, then tell that session to perform an approved harmless task. Confirm the acknowledgement names the intended session, and verify completion and the result through Fleet. While a spoken reply is playing, use the headset's configured interruption control and check that playback stops. Use the headset next-track control to snooze routine updates, complete another harmless task, then use previous-track to hear the digest. Confirm no other owner's phone receives the update. Unlock and end the call from the notification.

Record the phone model, OS, headset, app/server versions, results and any route changes. These are manual acceptance steps, not evidence that a physical phone or locked-screen behavior passed. Do not enable workspace edits without an explicit local opt-in and owner follow-up approval; review any resulting changes locally.

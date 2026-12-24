# USB push-to-talk voice test

This opt-in Android test uses the separate package `com.voicefleet.app.usbvoice`; it does not replace Fleet, Fleet Test, or the typed USB demo. The phone needs a Bluetooth call-audio headset, an installed offline English TTS voice, and a locally running authenticated USB voice bridge. No capture begins until the user taps **Tap to talk**. Approve Android microphone and Bluetooth permissions only if requested, then tap again. Wait for the **Listening** message, speak a supported short phrase, pause briefly, then tap **Send now**, or let the 10-second bound send it. Leaving the activity stops the turn. No microphone audio is saved.

The app first performs an authenticated, non-consuming `GET /ready` and displays “USB bridge ready” only after it succeeds and an offline English voice is available. The app adds 200 ms of leading and 300 ms of trailing silence, then posts each bounded 16 kHz mono PCM16 turn to `127.0.0.1:3219/turn` using the one-run bearer from the `bridge_secret` intent extra. Only loopback cleartext is enabled. It does not retry an uncertain request; inspect the intended session before sending again. The bridge defaults to one turn; its optional bounded session can accept up to three separate user-tapped turns with the same short-lived secret. Do not put the secret in source, logs or a shell history; transfer it through a private short-lived file, remove that file after the intent is delivered, and remove the USB reverse mapping when finished.

The app requests natural speech from the authenticated local bridge and falls back to an installed offline English voice if unavailable. It gives each remote request a 2.5-second deadline, speaks short sentences in order, and stops pending synthesis or playback when interrupted. The reply uses a temporary app-cache WAV; a muted `AudioTrack` checks its actual Bluetooth route before unmuting. Playback stops on route loss or activity exit. The WAV is deleted on completion and stale test WAVs are removed on the next launch. A successful automated build does not establish physical phone, headset or transcription behavior.

To build with the existing standalone toolchain and signing setup on Windows:

```powershell
$env:FLEET_USB_VOICE_TEST = '1'
node infra/android/standalone/build.mjs
```

The output is `artifacts/phone/fleet-usb-voice-arm64.apk`. Its PCM collection tests use an injected fake and do not open audio hardware. The bridge protocol and setup are documented in [USB voice fixture](../../usb-voice-check/README.md).

Android reports a single routed device before API 36, so simultaneous outputs cannot be ruled out using that API. On API 36 and later the player checks every reported route and refuses any non-Bluetooth output. [Android AudioTrack routing](https://developer.android.com/reference/android/media/AudioTrack) documents these limits.

See [Android speech playback](../standalone/SPEECH.md) for production call behavior and hardware-free timing limits.

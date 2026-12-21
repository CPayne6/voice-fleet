# Native shell

## Standalone Android APK

The first-run Android build works without a build-time server address. Download the **Standalone Android phone** workflow artifact or use the locally built `artifacts/phone/voice-fleet-arm64.apk`. This is a debug-signed ARM64 package for Android 9 and newer. It embeds the native voice service and loads the shared web client over HTTPS. It needs a [deployed server](SETUP.md) for sign-in and calls.

1. Install the APK from a trusted build. Verify the SHA-256 checksum against the matching build output.
2. Enter only the HTTPS origin of your Access-protected server. The address at the top of the screen follows sign-in redirects. Verify the identity provider before entering credentials.
3. Connect the earbuds, install an offline English speech voice, and tap **Headset**. Choose the turn mode and grant audio, Bluetooth and notification permissions. Listen for the connection announcement before locking the screen.
4. Say “Fleet, check status”. End the call using the notification or **Headset**. Switching servers stops the call and clears the app's web session.

### Rebuild

With Node 22, JDK 17 and Gradle 8.13 on the path, run these commands from the repository root.

```sh
gradle --no-daemon -p infra/android/standalone resolvePhone
node infra/android/standalone/build.mjs
```

The standalone packager uses AAPT2, D8 and apksig from Google Maven. It compiles against Android 15 API classes, packages the specific native libraries required by LiveKit and verifies both signatures. Its manifest is explicit. Review permissions, resources, native libraries and runtime initialization before changing dependencies. It does not automatically merge arbitrary library manifests.

Each clean build environment generates a new development key in ignored storage. Keep the same local key for updates. A different key, including one generated in another CI run or by the Tauri workflow, cannot update an existing installation with this package name. Uninstalling clears app data. Use managed release signing before distribution.

## Shared Tauri shell

The Tauri 2 shell shares the React/Vite frontend. Its Rust `runtime_platform` command reports the operating system; it does not change authentication. The scaffold follows [Tauri's project structure](https://v2.tauri.app/start/project-structure/) and uses a minimal [capability](https://v2.tauri.app/security/capabilities/) without plugin permissions.

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), Rust and the Tauri CLI. From `apps/client`, use `pnpm exec tauri dev` for desktop and `pnpm exec tauri build` after configuring distribution assets and signing. For mobile, install the Android SDK/NDK and Java or macOS with Xcode for iOS, then use `pnpm exec tauri android init` or `pnpm exec tauri ios init` on the respective build host. Follow the platform-specific Tauri setup and signing instructions before building. Generated projects are not included.

Android debug builds open the supplied HTTPS server origin in the main window, so its API and socket requests remain same-origin. Android does not register the native runtime command, and remote pages receive no Tauri capabilities. The local Vite proxy works only while the development server and control service are reachable. A device cannot use the host's loopback address; mobile development networking must be configured explicitly.

Cloudflare Access sign-in, session renewal and authenticated HTTP/socket connections in a native WebView are not implemented or validated. Do not bypass Access to make the shell connect. Native microphone permission, speech recognition, background audio, headset controls and locked-screen behavior are also not implemented or tested. Browser speech support cannot be assumed in mobile WebViews.

On this Windows host Node was available, but `rustc`, `cargo`, `adb`, `java` and `xcodebuild` were not found on PATH. Native compilation and device testing remain unverified.

## Android debug artifact

Run the **Android debug APK** workflow manually with the trusted HTTPS Fleet server origin. It builds the core package, generates icons and the Android project, adds internet and audio permissions, then uploads an arm64 debug APK. The workflow embeds the origin in the Android window configuration; only use a server you trust. This is a debug artifact, not a published or production-signed release. Device authentication and audio behavior still need validation.


### Android headset service

The Headset screen offers two controls before the call starts. Enable media buttons to request a [media session](https://developer.android.com/media/legacy/media-buttons) during the call. Disable them to keep another player in control. A play/pause press interrupts local speech or submits buffered audio. A second press within 80–380 ms asks the server to snooze routine updates. The first press still takes effect. Headset firmware may consume double presses or map them to track changes. The notification action remains available.

Select **Wait for a tap** to hold a turn across pauses. Speak the wake phrase and command, then tap. The server discards turns over one minute at the next tap. Without that option the server also commits after half a second of silence. Tap-only mode starts buffering at the first loud sound, including background noise. Hardware routing and timing are unverified on Sony earbuds.

The CI step injects a native Headset button and a microphone foreground service into the generated Tauri project. Sign in through the app first. Tap Headset, start voice and grant microphone, Bluetooth and notification permissions. End the session from the notification or Headset controls. This path uses the [LiveKit Android SDK](https://github.com/livekit/client-sdk-android) 2.32.0 directly and Android offline English text-to-speech. It does not grant microphone access to remote web content.

Build and test on a device before relying on it. Check Cloudflare cookie sharing, denial and revocation, Bluetooth routing, screen lock, speech playback and notification stop. A missing offline voice prevents speech playback. The standalone build passed package and signature checks. The Tauri Android workflow still requires a CI run.

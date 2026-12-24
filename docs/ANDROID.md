# Android phone setup

## Offline headset check

Pair the Bluetooth headset in Android and enable its media audio. Open **Fleet Test** and tap **Check headset** in the first setup dialog or on the app screen. Allow nearby-device access if Android asks. The app checks the Bluetooth output route and plays a short local cue; it does not need a server, sign-in, microphone, recording or network for this check. Set the desired media volume yourself. The status reports whether the cue was sent to the selected Bluetooth route; confirm by listening. If the route changes, the check stops. This media-output test does not prove microphone access, call-audio routing, voice commands or a live Fleet connection.

The status shows the check stage and a route type such as **Bluetooth media** or **Bluetooth LE headset**, without device identifiers. The app silently waits for a stable media route before the cue. If it reports a non-Bluetooth route or a changed route, reconnect the headset, check that Android's media output is the headset, and try again.

For the separate offline input check, tap **Check microphone** and allow microphone and nearby-device permissions when Android asks. After a visible countdown, the app checks for a stable Bluetooth call or LE microphone and shows the peak input level for up to five seconds. It ignores non-Bluetooth input, stops if the route changes or the app goes to the background, and saves or replays no audio. If permission is granted while the app is paused, tap the button again. Enable headset call audio in Android if no Bluetooth microphone is available. This check does not connect to the server or test live voice.

The side-by-side test build uses package `com.voicefleet.app.headsettest`, label **Fleet Test**, and no hosted App Links. To build it with the standalone tooling, set `FLEET_HEADSET_TEST=1` and leave `FLEET_HOSTED_ORIGIN` unset before running `node infra/android/standalone/build.mjs`. Its output is `artifacts/phone/fleet-headset-test-arm64.apk`. Verify the checksum and signing certificate before installation. It does not replace or remove the normal app.

The standalone phone APK is a debug-signed ARM64 build for Android 9 or newer. Download the **Standalone Android phone** workflow artifact or use `artifacts/phone/voice-fleet-arm64.apk`. Verify its SHA-256 against the matching build output before installing. Builds signed by different keys cannot update each other; uninstalling removes app data. See [native build notes](NATIVE.md) for rebuilding and signing.

1. Enter your deployed Fleet server's trusted HTTPS origin, such as `https://fleet.example.com`, with no path. Sign in through Cloudflare Access; check the domain shown during redirects before entering credentials. The server must already be deployed and reachable. **Server** changes the address, stops the call and clears the app's web session.
2. Connect a Bluetooth headset with call audio enabled. Configure Fleet speech or install an offline English Android text-to-speech voice. Tap **Headset**, choose whether to use headset media buttons, then tap **Start voice while screen is locked**. Grant the requested microphone, Bluetooth and notification permissions. Wait for “Voice Fleet connected” before locking the screen.
3. Say “Fleet, check status,” then tap **Send** in **Headset** or in the notification, or use the enabled headset shortcut described below. Use **Stop speech** in the notification to interrupt a reply. End the call with **End** in the notification or **Headset** → **End voice**.

With headset media buttons enabled, a deliberate single play/pause tap sends a buffered turn while listening. While Fleet is speaking, a single tap only stops playback. Fleet waits 380 ms for a second tap before sending. Next track snoozes routine updates for 15 minutes. Previous track requests a one-time digest. Two separate play/pause events within 80-380 ms request snooze and cancel the pending send. Events less than 80 ms apart are treated as repeats. On the Sony WF-1000XM6, [Sony's guide](https://helpguide.sony.net/mdr/2985/v1/en/contents/F038_Controlling_the_audio_device.html) maps the right earbud's single tap to play/pause, two quick taps to next track, and three quick taps to previous or current track. The left earbud's double and triple taps are Quick Access, not these media controls. Actual events depend on Bluetooth support, headset settings, Android routing and the active media session; they may be consumed by another app or differ on the device. Verify the mappings on the target earbuds before relying on them.

Every audio turn requires an explicit **Send** action or a single enabled headset tap while listening. You can pause while speaking. The server discards buffers longer than one minute at the next Send and asks you to repeat. After an interrupted connection, wait for the reconnect announcement and speak a fresh turn. The browser also has a **Send** button after you join voice.

Examples after the wake phrase include “check status,” “check task 2,” “what finished,” “snooze updates,” “stop speaking,” “live mode,” “digest mode,” “queue job review the changes,” and “tell task 2 check the tests.” Steering is queued for the selected task; approvals require the interface. Available actions depend on the server configuration.

**Bluetooth call audio is required** for the native voice call. The app waits up to eight seconds for Android to report a Bluetooth call route, and keeps the microphone off until the connection greeting has played. During a call it checks the route at least once per second and ends the call if that route disappears; speech playback also checks routing. Android may briefly reroute audio before the app detects the change. The headset media-button option is independent.

After a network disconnect, the service retries with increasing delays up to six times. The notification shows reconnection progress. The spoken reconnect alert depends on audio routing. The token request can store a refreshed Access cookie returned by the server. A redirect or 401/403 requires signing in again in the app before starting a new call; a connection failure alone does not establish that the session expired. Check that an offline English voice is installed if the call stops before connecting.

Before relying on the phone, physically verify sign-in, permission denial and regrant, headset microphone and output routing, wake phrase and response, tap and double-tap behavior, screen lock, disconnect and reconnect, and ending the call from the notification. These interactions have not been established by the source code alone.

With [named projects](RUNNER.md#named-projects) configured, say “Fleet, queue project Atlas to review the color scheme.” Listen for the project name and task number. Use the number for follow-ups. This feature requires a coding runner.

## Named sessions

After the wake phrase, say “start session login on project Atlas to review the form.” Use an allowlisted project from [named projects](RUNNER.md#named-projects), or say “start session login to review the form” for the default project. Choose a unique short name beginning with a letter. Names accept letters, digits and single hyphens.

Say “list sessions” to hear up to five sessions and their current task status. Say “check session login” or use its session number, for example “check session number two.” Session numbers and task numbers may differ. “Tell session login to check the mobile layout” queues a follow-up for that session's queued or running task. Finished sessions remain available for status checks. Use a new unique name to start another session after the earlier one finishes.

A task that requires approval waits for a decision in the interface. Use the native headset call or the dashboard's **Join voice** control for named session commands.

## External sessions

When your server operator has configured a connector, use its alias in every command. For a connector named **cloud**, say “Fleet, list sessions on cloud,” “Fleet, check session Atlas on cloud,” or “Fleet, tell session Atlas on cloud to check the mobile layout.” Use the session alias assigned by the operator. A session with the same name on another connector is separate.

Follow-ups require a running session and permission on that connector. If the phone says delivery could not be confirmed, check the external session before repeating the instruction. Connector replies describe status and omit external logs and provider messages.

## Headset sounds

The short sounds option is on by default. A single tone acknowledges a local send tap. Wait for the spoken reply to confirm server acceptance. A double tone signals an observed worker start when speech is idle and live updates are enabled. An incoming announcement can play a short cue before speech. Turn sounds off in **Headset** before starting a call. The app uses call audio and does not change system volume.

## Reply history

**Headset → Recent replies** shows up to 30 replies for the verified signed-in owner. The phone removes older origin-only history and hides history when the account cannot be verified. Account changes stop the active call; changing the server also clears local history. Clear history removes saved replies. Update the server and phone together: the phone requires the server's verified owner marker for voice and history.

## Optional hosted address and App Links

An operator may build the standalone APK with `FLEET_HOSTED_ORIGIN=https://fleet.example.com node infra/android/standalone/build.mjs`, or supply the optional hosted origin to the phone workflow. Use one canonical HTTPS DNS origin without a path or port. First launch offers that origin and a self-hosted alternative. Without this build setting, enter the self-hosted server as before.

To enable verified Android links, publish `https://fleet.example.com/.well-known/assetlinks.json` for package `com.voicefleet.app` with the SHA-256 fingerprint of the certificate that actually signs the distributed APK and relation `delegate_permission/common.handle_all_urls`. Verify domain association on a physical device with `adb shell pm get-app-links com.voicefleet.app`; signing with a different key requires the matching fingerprint. Only `/device?code=…` on the built-in hosted origin is accepted. A system camera or browser can open the link; manual code entry remains available. A link is a locator, not authorization: the owner must sign in and explicitly review each request. No camera permission is added to the app.

Hosted device setup remains unavailable until the server advertises the capability and the service is deployed. The build option alone does not provision a hosted service.
## Optional private Access build

Run the owner build from a Fleet source checkout at the matching release
revision. The Linux deployment bundle includes this guide but omits the
Android SDK build scripts.

The stock APK uses Android system trust. A dashboard reached through inspected
Cloudflare private Access needs an owner-specific build to trust the account's
Gateway CA. Use an exact dashboard hostname and the public PEM for one currently
valid self-signed Gateway root CA. Verify its fingerprint against the trusted
Cloudflare account console. Keep the certificate file and hostname outside the
repository and build locally. [Cloudflare user-side certificates](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/user-side-certificates/)

With Node 22.17+, JDK 17 and Gradle 8.13, run from the repository root:

```sh
gradle --no-daemon -p infra/android/standalone resolvePhone
node infra/android/standalone/build.mjs --owner-host fleet.example.test --owner-ca /private/gateway-root.pem
```

The build writes `artifacts/phone/voice-fleet-owner-arm64.apk`. The exact
dashboard host trusts the selected CA. Other hosts, including LiveKit WSS, use
Android system trust. Use a system-trusted certificate on the private WSS host.
The owner build is initially debug signed. Apply personal signing below before
installation and retain its signing identity for updates. Rebuild the owner APK
when the Gateway CA changes. Verify WebView sign-in, the native token request and
LiveKit on the enrolled Android phone before rollout.

## Optional personal signing

For repeated personal installs, keep a user-controlled Android signing keystore offline and use the same key for each update. The CI artifact is debug-signed with a newly generated key and is not a production release. The following helper does not create a key or install an app. Install Android SDK Build Tools and Java separately, verify the downloaded artifact and its SHA-256 through a trusted channel, and obtain the expected certificate fingerprint from your trusted key independently. Use absolute paths; replace the example hashes and version with independently checked values:

```sh
node infra/android/standalone/local-sign.cjs /private/input.apk /private/new-output.apk /private/release-key.p12 alias INPUT_SHA256 com.voicefleet.app 1 CERT_SHA256 /path/to/android-sdk/build-tools/35.0.0
```

Set `JAVA_HOME` first. The Android signer prompts interactively for the existing keystore and key passwords; do not place passwords in arguments or upload keys to CI. The helper checks the source hash, package and version, signs a private copy, verifies v2/v3 signatures and the expected certificate, and writes a new private APK and SHA-256 sidecar without overwriting existing files. Verify the new checksum and certificate fingerprint independently before installation. Keep backups of the key and recovery information securely; losing the key prevents ordinary same-identity updates. An installed build signed by a different key requires a supported signing-key rotation or uninstalling it, which clears app data. Android also requires a compatible nondecreasing version code. This personal workflow has not been validated as a production distribution process.

### Extending headset checks

The native Android app uses `HeadsetRouting<T>` for the Bluetooth call-route state and Bluetooth input/output inventory. `AndroidHeadsetRouting` supplies Android audio-device handles; `FleetCall` uses the call-route check, while the local microphone and output checks use the relevant device lists. Device selection and confirmation of the actual recorder or player route remain the responsibility of each audio session. A listed device is not proof that audio is routed to it.

For hardware-free checks, supply a fake `HeadsetRouting` and a fake `HeadsetOutput`; `HeadsetOutputController` owns the output check lifecycle. The microphone check accepts a `MicInput` that creates a `MicSession`, so a fake session can exercise its state and cancellation without recording audio. The standalone build runs the fake routing checks. Test actual Bluetooth handoff and loss separately on the intended headset; simulated checks do not establish hardware behavior.

# iOS offline headset test

This is a small native test app. It does not connect to a Fleet server, send data, save audio or provide a live voice call. The user explicitly starts each check. Output is permitted only on an actual Bluetooth A2DP, LE or HFP route. Microphone input requires an actual Bluetooth HFP route and iOS microphone permission; the app shows a peak level for up to five seconds without saving or replaying audio. It stops on an interruption, route loss or backgrounding. A2DP is output-only, and a paired headset is not proof that its call microphone is available.

The routing, permission, output and microphone boundaries are injected into the coordinator; the Apple adapter uses `AVAudioSession` and `AVAudioEngine`. The core package has fake-based tests. On a Mac with Xcode and XcodeGen installed:

```sh
swift test --package-path ios/FleetHeadset
cd ios/FleetHeadset
xcodegen generate
xcodebuild -project FleetHeadset.xcodeproj -scheme FleetHeadset -sdk iphonesimulator -configuration Debug CODE_SIGNING_ALLOWED=NO build
```

The simulator build is unsigned and does not validate Bluetooth or microphone hardware. For a physical device, open the generated project in Xcode, configure your own signing team and bundle identifier, and install using your existing Apple provisioning. Pair the headset in iOS settings. Tap **Check headset**, then **Check microphone** and grant permission only when ready. Check the route and displayed level; the app does not change system volume. No Apple credentials or provisioning are included in the repository.

The implementation follows Apple's documentation for [Bluetooth HFP input](https://developer.apple.com/documentation/avfaudio/avaudiosession/categoryoptions-swift.struct/allowbluetooth), [A2DP output](https://developer.apple.com/documentation/avfaudio/avaudiosession/categoryoptions-swift.struct/allowbluetootha2dp), and [route changes](https://developer.apple.com/documentation/avfaudio/avaudiosession/routechangenotification). iOS reports Bluetooth LE as an output route; this test accepts HFP for microphone input. Simulator checks cannot establish that a specific headset supports HFP or that an actual cue is audible. Physical hardware behavior and live Fleet integration remain unverified.

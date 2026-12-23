# Voice Fleet USB debug app

Open this directory as a project in Android Studio. Use JDK 17 and install Android SDK Platform 35 and Build Tools 35.0.0. To build on Windows from this directory, run:

```powershell
.\gradlew.bat :app:assembleDebug
```

The debug APK is at `app/build/outputs/apk/debug/app-debug.apk`. Android Studio uses the same module for Run and Apply Changes. The module compiles the shared native Android sources for editing, while its manifest only exposes the USB simulation activity.

The app shows **Voice Fleet USB** and uses package `com.voicefleet.app.usb`. It checks the fixture on `127.0.0.1:3215` through the USB reverse mapping. Type a transcript and tap **Send** to see the simulated reply.

Keep the same Android user directory for subsequent local builds so Android Studio and the wrapper reuse the same debug signing key. Gradle uses `ANDROID_USER_HOME` when set and otherwise uses the standard `.android` directory. Keep the debug key outside the repository.

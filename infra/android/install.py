import os, re
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

src = Path(__file__).parent
app = Path("apps/client/src-tauri/gen/android/app")
main = app / "src/main"
origin = os.environ["VITE_FLEET_SERVER"].rstrip("/")
assert re.fullmatch(r"https://[A-Za-z0-9.-]+(:[0-9]+)?", origin) and urlsplit(origin).hostname
activity, = main.rglob("MainActivity.kt")
text = activity.read_text()
anchor = "super.onCreate(savedInstanceState)"
if anchor not in text:
    text = re.sub(r'class MainActivity\s*:\s*TauriActivity\(\)\s*(?:\{\s*\})?\s*$', '''class MainActivity : TauriActivity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
    }
}''', text)
assert text.count(anchor) == 1
activity.write_text(text.replace(anchor, anchor + "\n        installCallButton(this)"))
activity.with_name("FleetCall.kt").write_text((src / "FleetCall.kt").read_text().replace("FLEET_ORIGIN", origin))
for name in ("OwnerGuard.kt", "HeadsetRouting.kt", "AndroidHeadsetRouting.kt", "BluetoothSpeechPlayback.kt", "SpeechSources.kt", "AndroidFleetSpeech.kt", "OfflineEnglishVoice.kt"):
    activity.with_name(name).write_text((src / "standalone" / name).read_text())
manifest = main / "AndroidManifest.xml"
tree = ET.parse(manifest)
root = tree.getroot()
ns = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ns)
a = "{" + ns + "}"
for perm in ["FOREGROUND_SERVICE", "FOREGROUND_SERVICE_MICROPHONE", "BLUETOOTH_CONNECT", "POST_NOTIFICATIONS"]:
    root.insert(0, ET.Element("uses-permission", {a+"name": "android.permission."+perm}))
application = root.find("application")
ET.SubElement(application, "service", {a+"name": ".FleetCall", a+"exported":"false", a+"foregroundServiceType":"microphone"})
ET.SubElement(application, "activity", {a+"name": ".CallPermission", a+"exported":"false"})
queries = ET.SubElement(root, "queries")
ET.SubElement(ET.SubElement(queries, "intent"), "action", {a+"name":"android.intent.action.TTS_SERVICE"})
tree.write(manifest, encoding="utf-8", xml_declaration=True)
with (app / "build.gradle.kts").open("a") as build:
    build.write('\nrepositories { maven { url = uri("https://jitpack.io") } }\ndependencies { implementation("io.livekit:livekit-android:2.32.0") }\n')

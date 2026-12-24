import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, mkdtempSync, chmodSync, copyFileSync, writeFileSync} from 'node:fs';
import {join, resolve, delimiter} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ownerTrust, ownerTrustXml} from './owner-trust.mjs';
import {hostedOrigin, appLinkFilter} from './app-links.mjs';

const trust=ownerTrust(process.argv.slice(2));
const hosted=hostedOrigin(process.env.FLEET_HOSTED_ORIGIN);
const headsetTest=process.env.FLEET_HEADSET_TEST === '1';
const usbVoice=process.env.FLEET_USB_VOICE_TEST === '1';
if (usbVoice && (headsetTest || hosted || trust)) throw Error('USB voice test cannot contain hosted links or owner trust');
if (headsetTest && (hosted || trust)) throw Error('Headset test builds cannot contain hosted links or owner trust');
const src=fileURLToPath(new URL('.',import.meta.url));
const base=resolve(src,'../../../artifacts/phone');
const work=mkdtempSync(join(base,'build-'));
const run=(cmd,args,cwd=work)=>execFileSync(cmd,args,{cwd,stdio:'inherit',windowsHide:true});
const files=(dir,ext)=>readdirSync(dir).filter(f=>f.endsWith(ext)).map(f=>join(dir,f));
const tool=(name)=>files(join(base,'tools'),'.jar').find(f=>f.includes(name));
const platform=files(join(base,'apiClasses'),'.jar')[0];
const libs=join(base,'phone');
const jars=files(libs,'.jar');
const native=[];
const packages=[];
const overlays=[];
run('jar',['xf',tool('aapt2-')]);
const aapt=join(work,process.platform==='win32'?'aapt2.exe':'aapt2');
chmodSync(aapt,0o755);
for (const [i,aar] of files(libs,'.aar').entries()) {
  const unpack=join(work,'lib'+i);
  mkdirSync(unpack);
  run('jar',['xf',aar],unpack);
  const classes=join(unpack,'classes.jar');
  if (existsSync(classes)) jars.push(classes);
  const abi=join(unpack,'jni','arm64-v8a');
  if(existsSync(abi)) native.push(...files(abi,'.so'));
  const res=join(unpack,'res');
  if(existsSync(res)) {
    const pkg=readFileSync(join(unpack,'AndroidManifest.xml'),'utf8').match(/package="([^"]+)"/)?.[1];
    if(pkg) packages.push(pkg);
    const zip=join(work,'resources'+i+'.zip');
    run(aapt,['compile','--dir',res,'-o',zip]);
    overlays.push('-R',zip);
  }
}
let manifest=usbVoice?join(src,'../usb-voice/AndroidManifest.xml'):join(src,'AndroidManifest.xml');
if (headsetTest) {
  const original=readFileSync(manifest,'utf8');
  let test=original.replace('package="com.voicefleet.app"','package="com.voicefleet.app.headsettest"')
    .replaceAll('com.voicefleet.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION','com.voicefleet.app.headsettest.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION')
    .replace('android:label="Voice Fleet"','android:label="Fleet Test"');
  for (const name of ['MainActivity','CallPermission','FleetCall']) test=test.replace(`android:name=".${name}"`,`android:name="com.voicefleet.app.${name}"`);
  if (test === original || !test.includes('package="com.voicefleet.app.headsettest"')) throw Error('Test manifest could not be constructed');
  manifest=join(work,'headset-test-manifest.xml');
  writeFileSync(manifest,test);
}
run(aapt,['compile','--dir',join(src,'res'),'-o','app.zip']);
overlays.push('-R','app.zip');
if (usbVoice) { run(aapt,['compile','--dir',join(src,'../usb-voice/res'),'-o','usb-voice.zip']); overlays.push('-R','usb-voice.zip'); }
if (trust) {
  const ownerRes=join(work,'owner-res');
  mkdirSync(join(ownerRes,'xml'),{recursive:true});
  mkdirSync(join(ownerRes,'raw'));
  writeFileSync(join(ownerRes,'xml','fleet_owner_trust.xml'),ownerTrustXml(trust.host));
  writeFileSync(join(ownerRes,'raw','fleet_owner_gateway_ca.cer'),trust.certificate);
  run(aapt,['compile','--dir',ownerRes,'-o','owner.zip']);
  overlays.push('-R','owner.zip');
  const stockManifest=readFileSync(manifest,'utf8');
  if (!stockManifest.includes('<application ') || stockManifest.includes('android:networkSecurityConfig')) {
    throw new Error('Unable to add owner trust to the stock manifest');
  }
  manifest=join(work,'AndroidManifest.xml');
  writeFileSync(manifest,stockManifest.replace('<application ',
    '<application android:networkSecurityConfig="@xml/fleet_owner_trust" '));
}
if (hosted) {
  const hostedRes=join(work,'hosted-res','values');
  mkdirSync(hostedRes,{recursive:true});
  writeFileSync(join(hostedRes,'hosted.xml'),`<resources><string name="fleet_hosted_origin">${hosted}</string></resources>`);
  run(aapt,['compile','--dir',join(work,'hosted-res'),'-o','hosted.zip']);
  overlays.push('-R','hosted.zip');
  const original=readFileSync(manifest,'utf8');
  const anchor='<activity android:name=".MainActivity" android:exported="true">';
  if (!original.includes(anchor)) throw Error('Main activity manifest anchor missing');
  manifest=join(work,'hosted-manifest.xml');
  writeFileSync(manifest,original.replace(anchor,anchor.replace('android:exported="true"','android:exported="true" android:launchMode="singleTop"') + appLinkFilter(hosted)));
}
run(aapt,['link','-I',platform,'--manifest',manifest,'--auto-add-overlay',
  '--java','generated','--extra-packages',packages.join(':'),'-o','resources.apk',...overlays]);
const sources=readdirSync(join(work,'generated'),{recursive:true}).filter(f=>f.endsWith('R.java')).map(f=>join('generated',f));
run('javac',['--release','11','-d','rclasses',...sources]);
run('jar',['cf','resources.jar','-C','rclasses','.']);
run('java',['-cp',join(base,'kotlinCompiler','*'),'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
  '-no-stdlib','-no-reflect','-classpath',[platform,...jars].join(delimiter),'-jvm-target','17','-d','phone.jar',
  join(src,'MainActivity.kt'),join(src,'OwnerGuard.kt'),join(src,'HeadsetRouting.kt'),join(src,'AndroidHeadsetRouting.kt'),join(src,'HeadsetCheck.kt'),join(src,'BluetoothSpeechPlayback.kt'),join(src,'SpeechSources.kt'),join(src,'AndroidFleetSpeech.kt'),join(src,'OfflineEnglishVoice.kt'),join(src,'MicCheck.kt'),join(src,'AndroidMicInput.kt'),join(src,'../FleetCall.kt'),...(usbVoice?['UsbVoiceCapture.kt','UsbVoiceActivity.kt'].map(name=>join(src,'../usb-voice',name)):[])]);
const testClasspath=[join(work,'phone.jar'),...jars.filter(file=>file.includes('kotlin-stdlib'))];
run('java',['-cp',join(base,'kotlinCompiler','*'),'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
  '-no-stdlib','-no-reflect','-classpath',testClasspath.join(delimiter),'-jvm-target','17','-d','headset-test.jar',
  join(src,'SpeechSourcesCheck.kt'),join(src,'HeadsetTapCheck.kt'),join(src,'HeadsetRoutingCheck.kt'),join(src,'MicCheckTest.kt'),join(src,'OwnerGuardCheck.kt'),...(usbVoice?[join(src,'../usb-voice/UsbVoiceCaptureCheck.kt')]:[])]);
run('java',['-cp',[join(work,'headset-test.jar'),...testClasspath].join(delimiter),'com.voicefleet.app.SpeechSourcesCheckKt']);
run('java',['-cp',[join(work,'headset-test.jar'),...testClasspath].join(delimiter),'com.voicefleet.app.HeadsetTapCheckKt']);
run('java',['-cp',[join(work,'headset-test.jar'),...testClasspath].join(delimiter),'com.voicefleet.app.HeadsetRoutingCheckKt']);
run('java',['-cp',[join(work,'headset-test.jar'),...testClasspath].join(delimiter),'com.voicefleet.app.MicCheckTestKt']);
run('java',['-cp',[join(work,'headset-test.jar'),...testClasspath].join(delimiter),'com.voicefleet.app.OwnerGuardCheckKt']);
if (usbVoice) run('java',['-cp',[join(work,'headset-test.jar'),...testClasspath].join(delimiter),'com.voicefleet.app.UsbVoiceCaptureCheckKt']);
run('java',['-Xmx2g','-cp',tool('r8-'),'com.android.tools.r8.D8','--release','--min-api','28',
  '--lib',platform,'--output','dex.zip','resources.jar','phone.jar',...jars]);
const signing=join(base,'debug.p12');
if (!existsSync(signing)) run('keytool',['-genkeypair','-storetype','PKCS12','-keystore',signing,
  '-storepass','android','-alias','fleet','-keyalg','RSA','-keysize','3072','-validity','3650','-dname','CN=Voice Fleet Local Debug']);
run('java',['-cp',tool('apksig-'),join(src,'PackagePhone.java'),signing,...native,'--',...jars]);
run(aapt,['dump','badging','signed.apk']);
copyFileSync(join(work,'signed.apk'),join(base,usbVoice?'fleet-usb-voice-arm64.apk':headsetTest?'fleet-headset-test-arm64.apk':trust?'voice-fleet-owner-arm64.apk':'voice-fleet-arm64.apk'));

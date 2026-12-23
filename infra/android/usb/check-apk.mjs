import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const [aapt, apk] = process.argv.slice(2);
const dump = (...args) => execFileSync(aapt, ['dump', ...args, apk], { encoding: 'utf8' });
const badging = dump('badging');
assert.match(badging, /package: name='com\.voicefleet\.app\.usb'/);
assert.match(badging, /launchable-activity: name='com\.voicefleet\.app\.usb\.UsbActivity'/);
assert.match(badging, /^application-debuggable$/m);
assert.match(badging, /android\.permission\.INTERNET/);
assert.doesNotMatch(badging, /android\.permission\.(?:RECORD_AUDIO|FOREGROUND_SERVICE_MICROPHONE|FOREGROUND_SERVICE_MEDIA_PROJECTION|CAMERA)/);

const manifest = dump('xmltree', '--file', 'AndroidManifest.xml');
assert.doesNotMatch(manifest, /CallPermission|FleetCall|ScreenCaptureService|com\.voicefleet\.app\.MainActivity/);
assert.match(manifest, /usesCleartextTraffic\(0x[\da-f]+\)=false/);
const resources = dump('resources');
const config = resources.match(/^\s*resource (0x[\da-f]+) xml\/loopback_network$/m);
assert.ok(config, 'Compiled loopback network security configuration is missing');
assert.ok(manifest.split(/\r?\n/).some(line =>
  line.includes('networkSecurityConfig(') && line.endsWith('@' + config[1])));
assert.deepEqual(
  dump('xmltree', '--file', 'res/xml/loopback_network.xml').trimEnd().split(/\r?\n/).map(line =>
    line.trim().replace(/ \(line=\d+\)$/, '')),
  [
    'E: network-security-config',
    'E: base-config',
    'A: cleartextTrafficPermitted=false',
    'E: domain-config',
    'A: cleartextTrafficPermitted=true',
    'E: domain',
    'A: includeSubdomains=false',
    "T: '127.0.0.1'",
  ],
);
console.log('Verified dedicated debug launcher, loopback-only cleartext and no microphone or camera permissions');

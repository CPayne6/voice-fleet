import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [aapt, fixture] = process.argv.slice(2);
const stock = 'artifacts/phone/voice-fleet-arm64.apk';
const owner = 'artifacts/phone/voice-fleet-owner-arm64.apk';
const xml = 'res/xml/fleet_owner_trust.xml';
const raw = 'res/raw/fleet_owner_gateway_ca.cer';
const dump = (...args) => execFileSync(aapt, ['dump', ...args], { encoding: 'utf8' });
const manifest = apk => dump('xmltree', '--file', 'AndroidManifest.xml', apk);
assert.doesNotMatch(manifest(stock), /networkSecurityConfig/);
assert.doesNotMatch(dump('resources', stock), /fleet_owner_trust|fleet_owner_gateway_ca/);

const ownerResources = dump('resources', owner);
const resourceId = name => {
  const entry = ownerResources.split(/\r?\n/).find(line => line.trim().endsWith(' ' + name));
  assert.ok(entry, `Compiled resource missing: ${name}`);
  return entry.trim().split(/\s+/)[1];
};
const configId = resourceId('xml/fleet_owner_trust');
const caId = resourceId('raw/fleet_owner_gateway_ca');
assert.ok(manifest(owner).split(/\r?\n/).some(line => line.includes('networkSecurityConfig(') && line.endsWith('@' + configId)));
const lines = dump('xmltree', '--file', xml, owner).trimEnd().split(/\r?\n/);
assert.deepEqual(lines.map(line => line.replace(/ \(line=\d+\)$/, '')), [
  'E: network-security-config',
  '    E: base-config',
  '      A: cleartextTrafficPermitted=false',
  '        E: trust-anchors',
  '            E: certificates',
  '              A: src="system" (Raw: "system")',
  '    E: domain-config',
  '      A: cleartextTrafficPermitted=false',
  '        E: domain',
  '          A: includeSubdomains=false',
  "            T: 'fleet.example.test'",
  '        E: trust-anchors',
  '            E: certificates',
  '              A: src=@' + caId,
]);
assert.deepEqual(execFileSync('unzip', ['-p', owner, raw]), new X509Certificate(readFileSync(fixture)).raw);
console.log('Compiled APKs preserve stock trust and scope the fixture CA to the exact owner host');

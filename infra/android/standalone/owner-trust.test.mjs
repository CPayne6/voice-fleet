import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ownerTrust, ownerTrustXml } from './owner-trust.mjs';

test('owner trust validates an exact host and one current root CA', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-owner-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const caPath = join(dir, 'fixture.pem');
  const leafPath = join(dir, 'leaf.pem');
  const privateKey = join(dir, 'fixture.key');
  const generate = (certificate, ca) => execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=Fleet disposable trust fixture', '-addext', `basicConstraints=critical,CA:${ca}`,
    '-keyout', privateKey, '-out', certificate,
  ], { stdio: 'ignore' });
  generate(caPath, 'TRUE');
  generate(leafPath, 'FALSE');
  const args = (host, ca = caPath) => [`--owner-host=${host}`, '--owner-ca', ca];
  const host = 'fleet.example.test';
  const pem = readFileSync(caPath, 'utf8');
  const fixture = new X509Certificate(pem);
  const validated = ownerTrust(args(host));
  assert.equal(validated.host, host);
  assert.deepEqual(validated.certificate, fixture.raw);
  assert.equal(ownerTrust([]), null);
  assert.throws(() => ownerTrust(['--owner-host', host]), /exactly once/);
  assert.throws(() => ownerTrust(['--owner-ca', caPath]), /exactly once/);
  assert.throws(() => ownerTrust([...args(host), '--owner-ca', caPath]), /exactly once/);
  assert.throws(() => ownerTrust(['--unexpected']), /Unknown option/);
  for (const bad of ['*.example.test', 'Fleet.example.test', 'https://fleet.example.test',
    'fleet.example.test:443', 'fleet.example.test.', 'fleet..test', '127.0.0.1', '[::1]', 'localhost',
    '-fleet.example.test', 'fleet_example.test', 'fleet.example.test</domain>', 'fleet.example.test\n',
    'xn--0.example.test', 'a'.repeat(64) + '.test']) {
    assert.throws(() => ownerTrust(args(bad)), /exact lowercase DNS name/);
  }
  assert.throws(() => ownerTrust(args(host, 'relative.pem')), /valid self-signed CA/);
  assert.throws(() => ownerTrust(args(host, leafPath)), /valid self-signed CA/);
  assert.throws(() => ownerTrust(args(host, privateKey)), /valid self-signed CA/);
  assert.throws(() => ownerTrust(args(host), fixture.validFromDate.getTime() - 1), /valid self-signed CA/);
  assert.throws(() => ownerTrust(args(host), fixture.validToDate.getTime()), /valid self-signed CA/);
  const badPath = join(dir, 'invalid.pem');
  for (const invalid of [pem + pem, pem + readFileSync(privateKey, 'utf8'),
    'unrelated\n' + pem, pem.replace('-----END CERTIFICATE-----', 'invalid')]) {
    writeFileSync(badPath, invalid);
    assert.throws(() => ownerTrust(args(host, badPath)), /valid self-signed CA/);
  }
  assert.equal(ownerTrustXml(host).match(/<domain /g).length, 1);
  assert.match(ownerTrustXml(host), /<domain includeSubdomains="false">fleet\.example\.test<\/domain>/);
  assert.match(ownerTrustXml(host), /<base-config[^>]+>\s*<trust-anchors>\s*<certificates src="system"/);
  assert.doesNotMatch(ownerTrustXml(host), /src="user"|<debug-overrides>/);
});

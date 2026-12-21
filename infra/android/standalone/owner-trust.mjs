import { X509Certificate } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { domainToASCII } from 'node:url';
import { parseArgs } from 'node:util';

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const certificatePem = /^-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END CERTIFICATE-----$/;

function validateHost(host) {
  const labels = host.split('.');
  if (host !== host.trim() || host.length > 253 || labels.length < 2 || !/^[a-z]/.test(labels.at(-1)) ||
      labels.some(label => !dnsLabel.test(label)) || domainToASCII(host) !== host) {
    throw new Error('Owner host must be one exact lowercase DNS name');
  }
}

function readRoot(path, now) {
  try {
    if (!isAbsolute(path)) throw new Error();
    const file = statSync(path);
    if (!file.isFile() || file.size > 16384) throw new Error();
    const pem = readFileSync(path, 'utf8').trim();
    const match = certificatePem.exec(pem);
    if (!match) throw new Error();
    const encoded = match[1].replace(/[\r\n]/g, '');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) throw new Error();
    const cert = new X509Certificate(bytes);
    if (!cert.raw.equals(bytes) || !cert.ca || !cert.checkIssued(cert) ||
        !cert.verify(cert.publicKey) || !(cert.validFromDate.getTime() <= now && now < cert.validToDate.getTime())) {
      throw new Error();
    }
    return cert.raw;
  } catch {
    throw new Error('Owner CA must be one currently valid self-signed CA certificate in an absolute PEM file');
  }
}

export function ownerTrust(args, now = Date.now()) {
  const { values } = parseArgs({
    args,
    options: { 'owner-host': { type: 'string', multiple: true }, 'owner-ca': { type: 'string', multiple: true } },
  });
  const hosts = values['owner-host'];
  const certificates = values['owner-ca'];
  if (!hosts && !certificates) return null;
  if (hosts?.length !== 1 || certificates?.length !== 1) {
    throw new Error('Supply --owner-host and --owner-ca exactly once together');
  }
  const [host] = hosts;
  validateHost(host);
  return { host, certificate: readRoot(certificates[0], now) };
}

export function ownerTrustXml(host) {
  validateHost(host);
  return `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="false">${host}</domain>
    <trust-anchors>
      <certificates src="@raw/fleet_owner_gateway_ca" />
    </trust-anchors>
  </domain-config>
</network-security-config>
`;
}

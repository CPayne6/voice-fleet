import { createHash } from 'node:crypto';

/** OIDC issuer + subject are the stable account identifier; never use email or a token as identity. */
export function ownerMarker(issuer:string,subject:string):string {
  if (typeof issuer !== 'string' || !issuer.trim() || typeof subject !== 'string' || !subject.trim()) throw Error('Invalid verified owner identity');
  return createHash('sha256').update('voice-fleet-owner-v1\0','utf8').update(JSON.stringify([issuer,subject]),'utf8').digest('hex');
}

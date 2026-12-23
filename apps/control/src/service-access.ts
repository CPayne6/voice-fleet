import type { JWTVerifyGetKey } from 'jose' with { 'resolution-mode': 'import' };

/** Cloudflare Access service-token assertion, separate from owner identity. */
export function createServiceVerifier(config: { issuer: string; audience: string; clientId: string }, keys?: JWTVerifyGetKey) {
  let keySet = keys;
  return async (token: string): Promise<void> => {
    const jose = await import('jose');
    keySet ??= jose.createRemoteJWKSet(new URL(`${config.issuer}/cdn-cgi/access/certs`));
    const { payload } = await jose.jwtVerify(token, keySet, {
      issuer: config.issuer, audience: config.audience, algorithms: ['RS256'], requiredClaims: ['exp', 'sub', 'type', 'common_name'],
    });
    if (payload.type !== 'app' || payload.sub !== '' || payload.common_name !== config.clientId) throw new Error('Service identity denied');
  };
}

/** Only these exact operations may use the separate service identity. */
export function isAgentRoute(method: string, path: string): boolean {
  return method === 'POST' && (path === '/api/pairing/start' ||
    /^\/api\/pairing\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/claim$/i.test(path) ||
    /^\/api\/paired\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:poll|result|events)$/i.test(path));
}

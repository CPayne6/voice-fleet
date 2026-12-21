import type { JWTVerifyGetKey } from 'jose' with { 'resolution-mode': 'import' };

type AccessConfig = { issuer: string; audience: string; owner: string };

export function createAccessVerifier(config: AccessConfig, keys?: JWTVerifyGetKey): (token: string) => Promise<string> {
  let keySet = keys;
  return async (token: string) => {
    const jose = await import('jose');
    keySet ??= jose.createRemoteJWKSet(new URL(`${config.issuer}/cdn-cgi/access/certs`));
    const { payload } = await jose.jwtVerify(token, keySet, {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub', 'email'],
    });
    if (typeof payload.sub !== 'string' || !payload.sub || payload.email !== config.owner) {
      throw new Error('Access identity is not authorized');
    }
    return payload.sub;
  };
}

import type { JWTVerifyGetKey } from 'jose' with { 'resolution-mode': 'import' };
import type { HostedOwner } from './hosted-devices';

/** Verify an interactive owner assertion; service-token assertions are not owners. */
export function createHostedOwnerVerifier(config:{issuer:string;audience:string}, keys?:JWTVerifyGetKey) {
  let keySet=keys;
  return async (token:string):Promise<HostedOwner> => {
    const jose=await import('jose');
    keySet ??= jose.createRemoteJWKSet(new URL(`${config.issuer}/cdn-cgi/access/certs`));
    const {payload}=await jose.jwtVerify(token,keySet,{issuer:config.issuer,audience:config.audience,algorithms:['RS256'],requiredClaims:['exp','sub','email']});
    if (payload.type!=='app' || typeof payload.sub!=='string' || !payload.sub.trim() || typeof payload.email!=='string' || !payload.email.trim() || payload.common_name !== undefined || payload.service_token_id !== undefined || payload.service_token_status === true) throw Error('Owner denied');
    return {issuer:config.issuer,subject:payload.sub};
  };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceVerifier, isAgentRoute } from './service-access';

test('service Access assertions require exact issuer, audience, identity, type and expiry', async () => {
  const { generateKeyPair, SignJWT } = await import('jose');
  const key = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const config = { issuer: 'https://team.cloudflareaccess.com', audience: 'service-audience', clientId: 'client.access' };
  const verify = createServiceVerifier(config, async () => key.publicKey);
  const sign = async (claims: Record<string, unknown> = {}, options: { issuer?:string; audience?:string; exp?:string | false; wrongKey?:boolean } = {}) => {
    let token = new SignJWT({ type:'app', common_name:config.clientId, sub:'', ...claims })
      .setProtectedHeader({alg:'RS256'}).setIssuer(options.issuer ?? config.issuer).setAudience(options.audience ?? config.audience);
    if (options.exp !== false) token = token.setExpirationTime(options.exp ?? '5m');
    return token.sign(options.wrongKey ? other.privateKey : key.privateKey);
  };
  await verify(await sign());
  for (const token of [await sign({common_name:'other'}), await sign({sub:'owner'}), await sign({type:'org'}),
    await sign({}, {issuer:'https://other.invalid'}), await sign({}, {audience:'owner'}), await sign({}, {exp:false}),
    await sign({}, {exp:'-1h'}), await sign({}, {wrongKey:true})]) await assert.rejects(verify(token));
});

test('service identity is restricted to exact agent POST endpoints', () => {
  const id = '8e38b0ea-4311-4c5b-925b-21c5cd509134';
  for (const path of ['/api/pairing/start', `/api/pairing/${id}/claim`, `/api/paired/${id}/poll`, `/api/paired/${id}/result`, `/api/paired/${id}/events`]) {
    assert.equal(isAgentRoute('POST', path), true);
    assert.equal(isAgentRoute('GET', path), false);
    assert.equal(isAgentRoute('POST', path + '/extra'), false);
  }
  for (const path of ['/api/pairing', `/api/pairing/${id}/approve`, `/api/pairing/${id}/revoke`, '/api/jobs', '/socket.io/']) assert.equal(isAgentRoute('POST', path), false);
});

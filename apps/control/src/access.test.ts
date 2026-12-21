import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createAccessVerifier } from './access';

const config = { issuer: 'https://example.cloudflareaccess.com', audience: 'fleet', owner: 'owner@example.com' };

test('verifies Access tokens and rejects invalid claims or signatures', async (t) => {
  const { generateKeyPair, SignJWT } = await import('jose');
  const trusted = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const verify = createAccessVerifier(config, async () => trusted.publicKey);
  const sign = async (claims: Record<string, unknown> = {}, options: { key?: typeof trusted.privateKey; exp?: string | false } = {}) => {
    let jwt = new SignJWT({ email: config.owner, ...claims })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(config.issuer)
      .setAudience(config.audience)
      .setSubject('user-123');
    if (options.exp !== false) jwt = jwt.setExpirationTime(options.exp ?? '5m');
    return jwt.sign(options.key ?? trusted.privateKey);
  };
  await t.test('accepts a valid token', async () => {
    assert.equal(await verify(await sign()), 'user-123');
  });
  await t.test('rejects a bad signature', async () => {
    await assert.rejects(verify(await sign({}, { key: other.privateKey })));
  });
  await t.test('rejects a wrong issuer', async () => {
    const token = await new SignJWT({ email: config.owner }).setProtectedHeader({ alg: 'RS256' }).setIssuer('https://wrong.example').setAudience(config.audience).setSubject('user-123').setExpirationTime('5m').sign(trusted.privateKey);
    await assert.rejects(verify(token));
  });
  await t.test('rejects a wrong audience', async () => {
    const token = await new SignJWT({ email: config.owner }).setProtectedHeader({ alg: 'RS256' }).setIssuer(config.issuer).setAudience('wrong').setSubject('user-123').setExpirationTime('5m').sign(trusted.privateKey);
    await assert.rejects(verify(token));
  });
  await t.test('rejects missing expiration', async () => {
    await assert.rejects(verify(await sign({}, { exp: false })));
  });
  await t.test('rejects expired tokens', async () => {
    await assert.rejects(verify(await sign({}, { exp: '-1h' })));
  });
  await t.test('rejects the wrong owner', async () => {
    await assert.rejects(verify(await sign({ email: 'other@example.com' })));
  });
  await t.test('rejects malformed tokens', async () => {
    await assert.rejects(verify('not-a-jwt'));
  });
});

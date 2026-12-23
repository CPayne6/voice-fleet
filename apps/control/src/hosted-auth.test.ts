import test from 'node:test';
import assert from 'node:assert/strict';
import {createHostedOwnerVerifier} from './hosted-auth';

test('hosted Access verifier accepts documented interactive application assertions only',async()=>{
 const jose=await import('jose');const {privateKey,publicKey}=await jose.generateKeyPair('RS256');const issuer='https://fixture.cloudflareaccess.com',audience='fixture-audience';const verify=createHostedOwnerVerifier({issuer,audience},async()=>publicKey);
 const sign=(claims:Record<string,unknown>,iss=issuer,aud=audience,exp='5m')=>new jose.SignJWT(claims).setProtectedHeader({alg:'RS256'}).setIssuer(iss).setAudience(aud).setExpirationTime(exp).sign(privateKey);
 const user={type:'app',email:'user@example.invalid',sub:'7335d417-61da-459d-899c-0a01c76a2f94',identity_nonce:'fixture-nonce',country:'US'};
 assert.deepEqual(await verify(await sign(user)),{issuer,subject:user.sub});
 for(const claims of [{...user,type:'org'},{...user,type:undefined},{...user,sub:''},{...user,sub:'   '},{...user,email:''},{type:'app',sub:'',common_name:'fixture.access'},{...user,common_name:'fixture.access'},{...user,service_token_id:'fixture'},{...user,service_token_status:true}]) await assert.rejects(verify(await sign(claims)));
 await assert.rejects(verify(await sign(user,'https://other.cloudflareaccess.com')));await assert.rejects(verify(await sign(user,issuer,'wrong-audience')));await assert.rejects(verify(await sign(user,issuer,audience,'-1s')));
 const hmac=await new jose.SignJWT(user).setProtectedHeader({alg:'HS256'}).setIssuer(issuer).setAudience(audience).setExpirationTime('5m').sign(new Uint8Array(32));await assert.rejects(verify(hmac));
});

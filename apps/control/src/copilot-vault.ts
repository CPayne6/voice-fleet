import type {CopilotTokens} from './copilot-github';
/** Server-only credential envelope; encryption key is supplied by host secret management. */
export type CopilotBinding = {issuer:string;subject:string;accountId:number};
function validate(key:Uint8Array,b:CopilotBinding){if(key.byteLength!==32||typeof b.issuer!=='string'||!b.issuer||b.issuer.length>500||typeof b.subject!=='string'||!b.subject||b.subject.length>500||!Number.isSafeInteger(b.accountId)||b.accountId<1)throw Error('Invalid credential binding');}
export async function sealCopilotTokens(key:Uint8Array,b:CopilotBinding,value:CopilotTokens):Promise<string>{
 validate(key,b);const jose=await import('jose');const data=new TextEncoder().encode(JSON.stringify(value));
 return new jose.CompactEncrypt(data).setProtectedHeader({alg:'dir',enc:'A256GCM',typ:'fleet-copilot',iss:b.issuer,sub:b.subject,account:b.accountId}).encrypt(key);
}
export async function openCopilotTokens(key:Uint8Array,b:CopilotBinding,ciphertext:string):Promise<CopilotTokens>{
 validate(key,b);if(typeof ciphertext!=='string'||ciphertext.length>16384)throw Error('Invalid credential envelope');const jose=await import('jose');
 try{const {plaintext,protectedHeader:h}=await jose.compactDecrypt(ciphertext,key,{keyManagementAlgorithms:['dir'],contentEncryptionAlgorithms:['A256GCM']});if(h.typ!=='fleet-copilot'||h.iss!==b.issuer||h.sub!==b.subject||h.account!==b.accountId)throw Error('Binding mismatch');const row=JSON.parse(new TextDecoder().decode(plaintext));if(typeof row.accessToken!=='string'||typeof row.refreshToken!=='string'||!Number.isSafeInteger(row.expiresAt)||!Number.isSafeInteger(row.refreshExpiresAt))throw Error('Invalid credential');return row;}catch{throw Error('Credential unavailable');}
}
export type OAuthOwner = {issuer:string;subject:string};
export async function sealOAuthVerifier(key:Uint8Array,owner:OAuthOwner,stateHash:string,verifier:string):Promise<string>{
 validate(key,{...owner,accountId:1});if(!/^[a-f0-9]{64}$/.test(stateHash)||!/^[A-Za-z0-9_-]{43,128}$/.test(verifier))throw Error('Invalid OAuth state');const jose=await import('jose');return new jose.CompactEncrypt(new TextEncoder().encode(verifier)).setProtectedHeader({alg:'dir',enc:'A256GCM',typ:'fleet-oauth-state',iss:owner.issuer,sub:owner.subject,state:stateHash}).encrypt(key);
}
export async function openOAuthVerifier(key:Uint8Array,owner:OAuthOwner,stateHash:string,ciphertext:string):Promise<string>{
 validate(key,{...owner,accountId:1});if(!/^[a-f0-9]{64}$/.test(stateHash)||typeof ciphertext!=='string'||ciphertext.length>4096)throw Error('Invalid OAuth state');const jose=await import('jose');try{const {plaintext,protectedHeader:h}=await jose.compactDecrypt(ciphertext,key,{keyManagementAlgorithms:['dir'],contentEncryptionAlgorithms:['A256GCM']});const verifier=new TextDecoder().decode(plaintext);if(h.typ!=='fleet-oauth-state'||h.iss!==owner.issuer||h.sub!==owner.subject||h.state!==stateHash||!/^[A-Za-z0-9_-]{43,128}$/.test(verifier))throw Error('Invalid state');return verifier;}catch{throw Error('OAuth state unavailable');}
}

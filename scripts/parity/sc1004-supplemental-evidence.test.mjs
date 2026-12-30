import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { verifySupplementalEvidence as verify } from './sc1004-supplemental-evidence.mjs';
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const now=1000;
const expected={schema:'sc1004-supplemental-dev-evidence/v1',repository:'Travelintrips/Sport-Center-Admin',pr:1004,
 headSha:'a'.repeat(40),baseSha:'b'.repeat(40),checkoutSha:'c'.repeat(40),checkoutTreeSha:'d'.repeat(40),
 runId:'123',runAttempt:1,gate:'sport-center-x904-rls-parity',nonce:'e'.repeat(64),manifestSha256:'f'.repeat(64),
 issuedAt:900,expiresAt:1800,keyId:createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')};
const payload={...expected,readOnly:true,exitCode:0,logSha256:'1'.repeat(64),finishedAt:950};
const encoded=p=>Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(p).sort(([a],[b])=>a<b?-1:a>b?1:0))));
const sig=p=>sign(null,encoded(p),privateKey);
test('synthetic signature is review evidence only; never grants CI or release',()=>{
 assert.deepEqual(verify(expected,payload,sig(payload),publicKey,now),
 {signatureVerified:true,scope:'supplemental-review-only',ciAuthorized:false,releaseAuthorized:false});
});
for(const [field,value] of [['pr',958],['headSha','b'.repeat(40)],['baseSha','a'.repeat(40)],['checkoutSha','e'.repeat(40)],['checkoutTreeSha','f'.repeat(40)],['runId','124'],['runAttempt',2],['gate','shared-dev-sql-integrity'],['nonce','1'.repeat(64)]]){
 test('rejects changed '+field,()=>{const p={...payload,[field]:value};assert.throws(()=>verify(expected,p,sig(p),publicKey,now));});
}
test('rejects an old PR even if expected and proof agree',()=>{const e={...expected,pr:958},p={...payload,pr:958};assert.throws(()=>verify(e,p,sig(p),publicKey,now));});
test('rejects expired evidence',()=>assert.throws(()=>verify(expected,payload,sig(payload),publicKey,1800)));
test('rejects an unapproved key',()=>assert.throws(()=>verify(expected,payload,sig(payload),generateKeyPairSync('ed25519').publicKey,now)));
test('requires an explicit key',()=>assert.throws(()=>verify(expected,payload,sig(payload),null,now)));
test('rejects modified signature',()=>assert.throws(()=>verify(expected,payload,Buffer.alloc(64),publicKey,now)));
for(const changes of [{readOnly:false},{exitCode:1},{logSha256:'0'.repeat(64)},{finishedAt:1001},{extraField:true}]){
 test('rejects nonconforming proof '+Object.keys(changes)[0],()=>{const p={...payload,...changes};assert.throws(()=>verify(expected,p,sig(p),publicKey,now));});
}

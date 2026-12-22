import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,sign,verify} from 'node:crypto';
import {createRegistrySigner} from './qaRegistrySigner.mjs';
import {signerMessage} from './qaGithubOwnerAttestation.mjs';
const obs=generateKeyPairSync('ed25519'),reg=generateKeyPairSync('ed25519'),fp=k=>createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex');
const t=new Date(Date.now()-1000).toISOString(),digest='b'.repeat(64);
const canonical=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canonical).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
function cfg(fault={}){
 const p={scope:'FIXTURE_QA_OBSERVER_ROSTER_ONLY',serialGuard:'TDBD234200545',sourceScriptSha256:'44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b',observedAt:t,rosterDigest:digest,count:112,complete:112,unique:112,group1:26,group2:86,other:0,slots:['QA-X904-PIN','QA-X904-VIS'].map(slot=>({slot,matches:1,group2Role0Enabled:1})),deviceReadsInitiated:0,deviceCommands:0};
 const e={payload:p,fingerprint:fp(obs.publicKey),signature:sign(null,Buffer.from('SC-X904-QA-OBSERVER-SNAPSHOT-V1\0'+canonical(p)),obs.privateKey).toString('base64url')};
 const row={read_only:'on',isolation:'repeatable read',rls_guard:'off',observed_at:t,user_count:112,complete_count:112,unique_count:112,incomplete_count:0,g1:26,g2:86,roster_digest:digest,qa_slots:['QA-X904-PIN','QA-X904-VIS'].map((slot,i)=>({slot,identity_ref:'sha256:'+(i?'a':'b').repeat(64),group2_role0_enabled:true,lan_matches:1,registry_exact:1,registry_total:1,snapshot_matches:1,grant_history:0,member_mapping:0,pool_conflicts:0,custody_history:0,membership_name:0,pending_commands:0,customer_accounts:0,booking_name_history:0,duplicate_uid_or_label:0}))};
 const calls=[],hmacKey=randomBytes(32);
 const signer=createRegistrySigner({scope:'FIXTURE_ATTESTATION',observerKey:obs.publicKey.export({format:'pem',type:'spki'}),registryPrivateKey:reg.privateKey,hmacKey,registryTarget:'DISPOSABLE_QA_ONLY',workerMode:'disabled',physicalMode:'disabled',openRegistrySession:async()=>({projectRef:'DISPOSABLE_QA_ONLY',tlsTargetVerified:!fault.tls,query:async(q,args)=>{calls.push(q);if(q.includes('WITH s AS')){assert.equal(args.length,1);assert.ok(Buffer.isBuffer(args[0]));assert.ok(q.includes('$1::bytea'));assert.ok(!q.includes(hmacKey.toString('hex')));return {rows:[row]}}return {rows:[]}},release:async()=>calls.push('RELEASE')})});
 return {e,row,signer,calls};
}
test('read-only bound aggregate produces registry signature only; owner and observer final signature still required',async()=>{const c=cfg(),r=await c.signer.prepare(c.e);assert.equal(r.observerFinalSignatureRequired,true);assert.equal(r.ownerReviewRequired,true);assert.equal(r.payload.slots.length,2);assert.ok(verify(null,signerMessage('registry',r.payload),reg.publicKey,Buffer.from(r.registrySignature,'base64url')));assert.equal(c.calls[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');assert.deepEqual(c.calls.slice(-2),['ROLLBACK','RELEASE'])});
test('observer tamper blocks source query',async()=>{const c=cfg();c.e.payload.count++;await assert.rejects(c.signer.prepare(c.e),/OBSERVER_PROOF_INVALID/);assert.equal(c.calls.length,0)});
test('wrong TLS provenance blocks query',async()=>{const c=cfg({tls:true});await assert.rejects(c.signer.prepare(c.e),/REGISTRY_CONNECTION_NOT_VERIFIED/);assert.deepEqual(c.calls,['RELEASE'])});
for(const [k,v] of [['read_only','off'],['isolation','read committed'],['rls_guard','on'],['roster_digest','a'.repeat(64)],['unique_count',111],['observed_at',new Date(Date.now()-301000).toISOString()]])test('registry aggregate rejects '+k,async()=>{const c=cfg();c.row[k]=v;await assert.rejects(c.signer.prepare(c.e),/REGISTRY_CORRELATION_FAILED/);assert.deepEqual(c.calls.slice(-2),['ROLLBACK','RELEASE'])});
test('registry conflict rejects',async()=>{const c=cfg();c.row.qa_slots[0].customer_accounts=1;await assert.rejects(c.signer.prepare(c.e),/REGISTRY_EXCLUSIVITY_FAILED/)});
test('identity reference must be distinct opaque digest',async()=>{const c=cfg();c.row.qa_slots[0].identity_ref=c.row.qa_slots[1].identity_ref;await assert.rejects(c.signer.prepare(c.e),/IDENTITY_PAIR_INVALID/)});

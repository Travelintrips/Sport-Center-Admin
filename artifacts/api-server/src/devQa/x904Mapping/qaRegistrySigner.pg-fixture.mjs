import {createRequire} from 'node:module';
import {networkInterfaces} from 'node:os';
import {generateKeyPairSync,randomBytes,createHash,sign,verify} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRegistrySigner} from './qaRegistrySigner.mjs';
import {signerMessage} from './qaGithubOwnerAttestation.mjs';
if(process.env.QA_REGISTRY_DISPOSABLE!=='1'||process.env.DATABASE_URL||process.env.PGHOST)throw Error('DISPOSABLE_ONLY');
assert.deepEqual(Object.keys(networkInterfaces()).sort(),['lo']);
const require=createRequire(import.meta.url),{Client}=require('/opt/cst-bizportal-gmail-dev/node_modules/.pnpm/pg@8.23.0/node_modules/pg');
const scope='FIXTURE_ATTESTATION',registryTarget='DISPOSABLE_QA_ONLY',serial='TDBD234200545';
const obs=generateKeyPairSync('ed25519'),reg=generateKeyPairSync('ed25519'),hmacKey=randomBytes(32);
const fp=k=>createHash('sha256').update(k.export({format:'der',type:'spki'})).digest('hex');
const canonical=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canonical).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
const rows=[['fixture-pin-a','QA-X904-PIN','0','2','true'],['fixture-pin-b','QA-X904-VIS','0','2','true']];
const digest=createHash('sha256').update(rows.map(r=>r.map(v=>Buffer.from(v).toString('hex')).join(':')).sort().join('\n')).digest('hex');
const p={scope:'FIXTURE_QA_OBSERVER_ROSTER_ONLY',serialGuard:serial,sourceScriptSha256:'44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b',observedAt:new Date(Date.now()-1000).toISOString(),rosterDigest:digest,count:2,complete:2,unique:2,group1:0,group2:2,other:0,slots:['QA-X904-PIN','QA-X904-VIS'].map(slot=>({slot,matches:1,group2Role0Enabled:1})),deviceReadsInitiated:0,deviceCommands:0};
const e={payload:p,fingerprint:fp(obs.publicKey),signature:sign(null,Buffer.from('SC-X904-QA-OBSERVER-SNAPSHOT-V1\0'+canonical(p)),obs.privateKey).toString('base64url')};
async function readSession(){
 const c=new Client({host:'127.0.0.1',port:5432,database:'x904_qa_registry_fixture',user:'fixture_registry_read_only',ssl:false,connectionTimeoutMillis:1500});
 await c.connect();
 const r=await c.query("SELECT current_user AS role, has_table_privilege(current_user,'sport_center.gym_x904_lan_users','INSERT,UPDATE,DELETE,TRUNCATE') AS writable");
 assert.equal(r.rows[0].role,'fixture_registry_read_only');assert.equal(r.rows[0].writable,false);
 return {projectRef:registryTarget,tlsTargetVerified:true,query:(q,p)=>c.query(q,p),release:()=>c.end()};
}
const build=key=>createRegistrySigner({scope,registryTarget,observerKey:obs.publicKey.export({format:'pem',type:'spki'}),registryPrivateKey:reg.privateKey,hmacKey:key,workerMode:'disabled',physicalMode:'disabled',openRegistrySession:readSession});
const signer=build(hmacKey);
let first;
test('direct PostgreSQL aggregate, HMAC pair, registry signature valid without raw values',async()=>{
 first=await signer.prepare(e);
 assert.ok(verify(null,signerMessage('registry',first.payload),reg.publicKey,Buffer.from(first.registrySignature,'base64url')));
 assert.equal(first.payload.slots.length,2);
 for(const s of first.payload.slots)assert.match(s.identityRef,/^sha256:[a-f0-9]{64}$/);
 assert.notEqual(first.payload.slots[0].identityRef,first.payload.slots[1].identityRef);
 assert.ok(!JSON.stringify(first).includes('fixture-pin-'));
 assert.equal(first.ownerReviewRequired,true);
});
test('same HMAC custody and exact source pair stays stable across connections',async()=>{
 const next=await signer.prepare(e);assert.deepEqual(next.payload.slots.map(s=>s.identityRef),first.payload.slots.map(s=>s.identityRef));assert.notEqual(next.payload.evidenceId,first.payload.evidenceId);
});
test('different HMAC custody cannot produce the same permanent refs',async()=>{
 const next=await build(randomBytes(32)).prepare(e);
 assert.notDeepEqual(next.payload.slots.map(s=>s.identityRef),first.payload.slots.map(s=>s.identityRef));
});
test('read-only role cannot mutate fixture operational tables',async()=>{
 const c=await readSession();try{await assert.rejects(c.query("INSERT INTO sport_center.sport_customers VALUES ('synthetic')"),/permission denied/)}finally{await c.release()}
});

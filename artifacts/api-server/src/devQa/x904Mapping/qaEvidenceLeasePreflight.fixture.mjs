import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,randomUUID,sign} from 'node:crypto';
import {message} from './qaDurableAttestation.mjs';
import {makeQaEvidenceLeasePlan as plan} from './qaEvidenceLeasePreflight.mjs';
const roles=['observer','registry','owner'],keys=Object.fromEntries(roles.map(k=>[k,generateKeyPairSync('ed25519')]));
const roots=Object.fromEntries(roles.map(k=>[k,keys[k].publicKey.export({format:'pem',type:'spki'})]));
const hash=x=>createHash('sha256').update(x).digest('hex');
const d=()=>hash(randomUUID());
const now=Date.now(),t=new Date(now-1000).toISOString(),projectRef='DISPOSABLE_QA_ONLY';
function envelope(){
 const roster=d(),p={scope:'FIXTURE_ATTESTATION',serial:'TDBD234200545',candidate:'32d9f0174e288dcf7d01d454f1b5b31e846baf7e',evidenceId:randomUUID(),observedAt:t,registryObservedAt:t,rosterDigest:roster,registryDigest:roster,rosterComplete:true,group1:26,group2:86,other:0,slots:['PIN','VIS'].map(kind=>({slot:'QA-X904-'+kind,kind,identityRef:'sha256:'+d(),group:2,role:0,enabled:true,uniqueRoster:true,customerLinks:0,memberLinks:0,bookingLinks:0,grantLinks:0,custodyLinks:0,poolConflicts:0,pendingCommands:0})),ownerDesignation:true,visCustody:true};
 return {payload:p,signatures:Object.fromEntries(roles.map(k=>[k,sign(null,message(k,p),keys[k].privateKey).toString('base64url')]))};
}
function cfg(){return {scope:'FIXTURE_ATTESTATION',roots,envelope:envelope(),now,custody:Object.fromEntries(roles.map(k=>[k,{custodian:'FIXTURE_'+k,rootDigest:hash(keys[k].publicKey.export({format:'der',type:'spki'})),authorityVerified:true,privateKeyExported:false}])),catalog:{projectRef,database:'x904_qa_durable_fixture',observedAt:t,namespace:1,dormantRoles:['sc_qa_x904_owner','sc_qa_x904_evidence','sc_qa_x904_writer','sc_qa_x904_auditor'],activeMemberships:0,recordedInserts:0,nonQaReadTables:0,nonQaWriteTables:0,nonQaDefinerRoutines:0,createSchemaAllowed:false,publicCreateAllowed:false,publicInvokerRoutineCount:26,publicRoutineAuditPassed:true},runner:{projectRef,dedicatedOneShot:true,fixedStatementsOnly:true,credentialsInMemoryOnly:true,tlsTargetVerified:true,cleanupVerified:true,writerRemainsNoLogin:true,workerMode:'disabled',physicalMode:'disabled'}}}
test('good synthetic plan is 90s evidence-only, no role enablement',()=>{const p=plan(cfg());assert.deepEqual(p.roles,['sc_qa_x904_evidence']);assert.equal(p.roleEnabled,false);assert.equal(p.credentialCreated,false);assert.equal(p.writerEnabled,false);assert.equal(Date.parse(p.expiresAt)-now,90000)});
test('same custodian forbidden',()=>{const c=cfg();c.custody.owner.custodian=c.custody.observer.custodian;assert.throws(()=>plan(c),/INDEPENDENT_CUSTODY_REQUIRED/)});
test('unverified custodian forbidden',()=>{const c=cfg();c.custody.owner.authorityVerified=false;assert.throws(()=>plan(c),/INDEPENDENT_CUSTODY_REQUIRED/)});
test('root substitution forbidden',()=>{const c=cfg();c.custody.owner.rootDigest=d();assert.throws(()=>plan(c),/INDEPENDENT_CUSTODY_REQUIRED/)});
test('private key export forbidden',()=>{const c=cfg();c.custody.observer.privateKeyExported=true;assert.throws(()=>plan(c),/INDEPENDENT_CUSTODY_REQUIRED/)});
test('fixture cannot plan DEV lease',()=>{const c=cfg();c.scope='DEV_ATTESTATION';assert.throws(()=>plan(c),/WRONG_SCOPE/)});
for(const [key,value] of [['nonQaReadTables',1],['nonQaWriteTables',1],['nonQaDefinerRoutines',1],['publicRoutineAuditPassed',false],['activeMemberships',1],['recordedInserts',1],['projectRef','wrong']]){
 test('catalog blocks '+key,()=>{const c=cfg();c.catalog[key]=value;assert.throws(()=>plan(c),/CATALOG_GUARD_BLOCKED/)});
}
test('catalog stale blocked',()=>{const c=cfg();c.catalog.observedAt=new Date(now-61000).toISOString();assert.throws(()=>plan(c),/CATALOG_STALE/)});
for(const key of ['fixedStatementsOnly','tlsTargetVerified','cleanupVerified','credentialsInMemoryOnly','writerRemainsNoLogin']){
 test('runner blocks '+key,()=>{const c=cfg();c.runner[key]=false;assert.throws(()=>plan(c),/RUNNER_GUARD_BLOCKED/)});
}
test('tampering signed payload denied',()=>{const c=cfg();c.envelope.payload.group1++;assert.throws(()=>plan(c),/SIGNATURE_INVALID/)});

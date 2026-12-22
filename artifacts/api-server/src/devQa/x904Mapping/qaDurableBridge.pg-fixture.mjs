// Requires disposable PostgreSQL container network namespace; never run against DEV.
import {createRequire} from 'node:module';
import {generateKeyPairSync,sign,randomUUID,createHash} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {networkInterfaces} from 'node:os';
import {createQaDurableBridge} from './qaDurableBridge.mjs';
import {message} from './qaDurableAttestation.mjs';
if(process.env.QA_BRIDGE_DISPOSABLE!=='1'||process.env.PGHOST||process.env.DATABASE_URL)throw Error('DISPOSABLE_ONLY');
assert.deepEqual(Object.keys(networkInterfaces()).sort(),['lo']);
const require=createRequire(import.meta.url);
const {Client}=require('/opt/cst-bizportal-gmail-dev/node_modules/.pnpm/pg@8.23.0/node_modules/pg');
const target={projectRef:'DISPOSABLE_QA_ONLY',database:'x904_qa_durable_fixture'};
const roles=['observer','registry','owner'],keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
const roots=Object.fromEntries(roles.map(r=>[r,keys[r].publicKey.export({format:'pem',type:'spki'})]));
const allowed=new Set(['sc_qa_x904_evidence','sc_qa_x904_writer','sc_qa_x904_auditor']);
const openRoleSession=async(d)=>{
 assert.equal(d.database,target.database);assert.equal(d.projectRef,target.projectRef);assert.ok(allowed.has(d.role));
 const c=new Client({host:'127.0.0.1',port:5432,database:d.database,user:d.role,ssl:false,connectionTimeoutMillis:1500,application_name:'disposable_qa_bridge_fixture'});
 await c.connect();
 return {...d,query:(q,p)=>c.query(q,p),release:()=>c.end()};
};
const bridge=createQaDurableBridge({scope:'FIXTURE_ATTESTATION',roots,workerMode:'disabled',physicalMode:'disabled',target,openRoleSession});
const digest=()=>createHash('sha256').update(randomUUID()).digest('hex');
const refs={PIN:'sha256:'+digest(),VIS:'sha256:'+digest()};
function evidence(){
 const d=digest(),t=new Date(Date.now()-1000).toISOString(),p={scope:'FIXTURE_ATTESTATION',serial:'TDBD234200545',candidate:'32d9f0174e288dcf7d01d454f1b5b31e846baf7e',evidenceId:randomUUID(),observedAt:t,registryObservedAt:t,rosterDigest:d,registryDigest:d,rosterComplete:true,group1:26,group2:86,other:0,slots:['PIN','VIS'].map(kind=>({slot:'QA-X904-'+kind,kind,identityRef:refs[kind],group:2,role:0,enabled:true,uniqueRoster:true,customerLinks:0,memberLinks:0,bookingLinks:0,grantLinks:0,custodyLinks:0,poolConflicts:0,pendingCommands:0})),ownerDesignation:true,visCustody:true};
 return {payload:p,signatures:Object.fromEntries(roles.map(r=>[r,sign(null,message(r,p),keys[r].privateKey).toString('base64url')]))};
}
const e=evidence();
const newCase=(flow,kind)=>({caseId:randomUUID(),evidenceId:e.payload.evidenceId,flow,kind,bookingRef:'QA_BOOKING:'+randomUUID(),paymentRef:'QA_PAYMENT:'+randomUUID(),grantRef:'QA_GRANT:'+randomUUID()});
test('initial aggregate through actual PG role, empty ledger',async()=>{const r=await bridge.status();assert.equal(r.evidenceCount,0);assert.equal(r.caseCount,0)});
test('publish signed fixture via actual PG parameterized driver',async()=>{const r=await bridge.publish(e);assert.equal(r.evidenceId,e.payload.evidenceId);assert.equal(r.physicalAcceptance,false)});
test('replay refused by actual PostgreSQL',async()=>{await assert.rejects(bridge.publish(e),/QA_OPERATION_REJECTED/)});
for(const flow of ['ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS']){
 test('actual PG bridge '+flow,async()=>{
  const kind=flow.endsWith('PIN')?'PIN':'VIS',p=newCase(flow,kind);
  const a=await bridge.admit(p);assert.equal(a.caseId,p.caseId);assert.equal(a.operationalBookingWrites,false);
  await assert.rejects(bridge.admit(newCase(flow,kind)),/QA_OPERATION_REJECTED/);
  const r=await bridge.closeMarker(p.caseId);assert.equal(r.outcome,'QA_CASE_MARKER_CLOSED');assert.equal(r.physicalAcceptance,false);
  assert.equal((await bridge.closeMarker(p.caseId)).outcome,'QA_CASE_MARKER_UNCHANGED');
  await assert.rejects(bridge.admit({...p,caseId:randomUUID()}),/QA_OPERATION_REJECTED/);
 });
}
test('independent actual aggregate: one evidence, six cases, zero open, no physical claims',async()=>{
 const r=await bridge.status();assert.equal(r.evidenceCount,1);assert.equal(r.caseCount,6);assert.equal(r.openCount,0);assert.equal(r.physicalCommandsEnabled,false);assert.equal(r.physicalAcceptance,false);
});

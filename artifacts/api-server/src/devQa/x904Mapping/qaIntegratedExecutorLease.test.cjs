const assert=require('node:assert/strict'),c=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {openIntegration,createFixtureLease,sign,verifyWitness,witness,fixtureBridge,validateResult}=require('./qaIntegratedExecutorLease.fixture.cjs');
const {flows,executor}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const {domain}=require('./qaLeaseEvidence.cjs');
let passed=0,transitions=0;
const root=fs.realpathSync(os.tmpdir()),keys=Object.fromEntries(['request','ack','observer'].map(r=>[r,c.generateKeyPairSync('ed25519')]));
const env=l=>sign(l,keys.request.privateKey,domain.fixtureLease);
const runId=c.randomUUID(),lease=(action='ACTIVATE_USER',flow='ADMIN_PIN',caseId=c.randomUUID(),now=Date.now())=>createFixtureLease(flow,action,caseId,runId,now);
const mock=l=>({mode:'FIXTURE_ONLY',commandId:l.commandId,leaseId:l.leaseId,sourceHash:executor,legacyProjection:'MOCK_ACK_SUCCESS',mockPersistedState:'completed',mockGroup:l.after,mockWrites:1,result:{readBackConfirmed:true,deviceUid:1234,beforeCount:2,afterCount:2,beforeGroup:l.before,afterGroup:l.after,enabledAfter:true,accessBlockedByGroup:l.after===2,errorCode:null},actualCommands:0});
function withDb(fn,bridge=mock,clock=Date.now){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(root,'sc-x904-lease-fixture-')));
 let db;try{db=openIntegration(dir,{mode:'FIXTURE_ONLY',...keys,bridge,clock});fn(db,dir);passed++}finally{db?.close();fs.rmSync(dir,{recursive:true,force:true})}
}
const historic=Date.parse(witness.payload.issuedAt)+1;
assert.equal(verifyWitness(witness,witness.payload.challenge,historic).readiness,true);passed++;
for(const [w,ch,now] of [[witness,'a'.repeat(64),historic],[witness,witness.payload.challenge,historic+300001],[{...witness,proof:'a'.repeat(86)},witness.payload.challenge,historic],[{...witness,payload:{...witness.payload,ackIssued:true}},witness.payload.challenge,historic]]){assert.throws(()=>verifyWitness(w,ch,now));passed++}
withDb(db=>{for(const f of Object.keys(flows)){const a=lease('ACTIVATE_USER',f);assert.equal(db.run(env(a)).result,'INTEGRATED_FIXTURE_PASS');const s=lease('SUSPEND_USER',f,a.caseId);assert.equal(db.run(env(s)).result,'INTEGRATED_FIXTURE_PASS');transitions+=2}assert.equal(db.status().complete,12);assert.equal(db.status().audit,24)},process.argv.includes('--windows-bridge')?fixtureBridge:mock);
let calls=0;
withDb(db=>{const l=lease();let e=env(l);e.signature='a'.repeat(86);assert.throws(()=>db.run(e),/LEASE_SIGNATURE/);assert.equal(calls,0);assert.throws(()=>db.run(env({...l,mode:'ACTUAL_EVIDENCE_ONLY'})),/ACTUAL_EXECUTION_HOLD/);assert.equal(calls,0);db.run(env(l));assert.equal(calls,1);assert.throws(()=>db.run(env(l)));assert.equal(calls,1)},l=>{calls++;return mock(l)});
withDb(db=>{const l=lease();assert.throws(()=>db.run(env({...l,caseDigest:'a'.repeat(64)})),/REVIEW_WITNESS_BINDING/);assert.equal(db.status().leases,0)});
withDb(db=>{assert.throws(()=>db.run(env(lease('SUSPEND_USER'))),/ACTIVATION_NOT_COMPLETE/);assert.equal(db.status().leases,0)});
for(const modify of [
 r=>{r.mockPersistedState='failed'},r=>{r.result.beforeGroup=r.result.afterGroup},r=>{r.result.readBackConfirmed=false},r=>{r.result.deviceUid=9999},r=>{r.result.afterCount=3},r=>{r.commandId=c.randomUUID()},r=>{r.actualCommands=1},r=>{r.result.enabledAfter=false},r=>{r.legacyProjection='MOCK_ACK_FAILURE'}
])withDb((db,dir)=>{assert.throws(()=>db.run(env(lease())));assert.equal(db.status().complete,0);assert.ok(db.status().gate.active);const reopened=openIntegration(dir,{mode:'FIXTURE_ONLY',...keys,bridge:mock});try{assert.throws(()=>reopened.run(env(lease())),/EXCLUSIVE_HOLD/)}finally{reopened.close()}},l=>{const r=mock(l);modify(r);return r});
withDb(db=>{assert.throws(()=>db.run(env(lease())),/TIMEOUT/);assert.throws(()=>db.run(env(lease())),/EXCLUSIVE_HOLD/)},()=>{throw Error('TIMEOUT')});
let clock=Date.now();
withDb(db=>{assert.throws(()=>db.run(env(lease('ACTIVATE_USER','ADMIN_PIN',c.randomUUID(),clock))),/POST_CALL_LEASE_EXPIRED/);assert.equal(db.status().complete,0);assert.ok(db.status().gate.active)},l=>{clock+=31000;return mock(l)},()=>clock);
console.log(JSON.stringify({result:'INTEGRATION_FIXTURE_PASS',passed,transitions,exactWindowsSource:process.argv.includes('--windows-bridge'),actualAck:0,actualCommands:0,physicalAcceptance:false}));

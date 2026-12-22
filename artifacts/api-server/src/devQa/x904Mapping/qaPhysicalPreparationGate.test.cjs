const assert=require('node:assert/strict'),c=require('node:crypto'),os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {canon}=require('./qaRegistryConnectorWitness.cjs'),{sha}=require('./qaConnectorEnrollment.cjs'),{serial,candidate,pair,executor}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const {validatePreparation,classifyInventory,openFixtureConsent,domains,head,review,actualDispatch}=require('./qaPhysicalPreparationGate.cjs'),w=require('./qaPhysicalPreparationWitness.json');
const kp=Object.fromEntries(['owner','executor','observer'].map(r=>[r,c.generateKeyPairSync('ed25519')]));
const keys=Object.fromEntries(Object.entries(kp).map(([k,v])=>[k,v.publicKey]));
const sign=(p,r,d)=>({payload:p,signature:c.sign(null,Buffer.from(d+'\0'+canon(p)),kp[r].privateKey).toString('base64url')});
const now=Date.now(),iso=t=>new Date(t).toISOString(),id=()=>c.randomUUID();
function make(action='ACTIVATE_USER',caseId=id(),identityRef=sha('fixture-only'),flow='ADMIN_PIN'){
 const before=action==='ACTIVATE_USER'?2:1,after=3-before,common={caseId,identityRef,flow,serial,sourceHash:executor,pairDigest:pair,candidate,action,before,after,commandId:id(),leaseId:id()};
 const b=sign({...common,mode:'FIXTURE_ONLY',observedAt:iso(now-2000),group:before,complete:true,unique:true,count:112,nonTargetDigest:sha('unchanged'),group2CannotUnlock:true},'observer',domains.baseline);
 const e=sign({...common,mode:'FIXTURE_ONLY',purpose:'SYNTHETIC_PER_ACTION_CONSENT',consentId:id(),reviewHead:head,reviewId:review,issuedAt:iso(now-1000),expiresAt:iso(now+10000),globalExclusive:true,qaOnly:true,noOperationalPool:true,dispatchAuthorized:false,baselineDigest:sha(b)},'owner',domains.consent);
 const a=sign({...common,mode:'FIXTURE_ONLY',consentDigest:sha(e),at:iso(now-500),sdkSetSucceeded:true,readBackConfirmed:true,persistedState:'completed',result:'SIMULATED_READBACK'},'executor',domains.ack);
 const o=sign({...common,mode:'FIXTURE_ONLY',ackDigest:sha(a),at:iso(now),group:after,complete:true,unique:true,count:112,nonTargetDigest:b.payload.nonTargetDigest},'observer',domains.readback);
 return {e,b,a,o};
}
let passed=0;
function test(fn){const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-consent-fixture-')));const db=openFixtureConsent(dir,keys,()=>now);try{fn(db,dir);passed++}finally{db.close();fs.rmSync(dir,{recursive:true,force:true})}}
(async()=>{
 const h=await validatePreparation(w,now,true);assert.equal(h.resolver,'PASS_AT_RECORDED_TIME');assert.equal(h.rows.length,6);assert.equal(h.inventory.globalExclusive,false);assert.equal(h.inventory.missingPrimaryMutex.length,3);assert.equal(h.actualAck,false);passed++;
 await assert.rejects(()=>validatePreparation(w,Math.max(now,Date.parse(w.resolution.verifiedAt)+310000)),/FRESHNESS|RUNTIME_GATE/);passed++;
 const drift=structuredClone(w.inventory);drift.sources[0].sha256='0'.repeat(64);assert.throws(()=>classifyInventory(drift),/SOURCE_DRIFT/);passed++;
 assert.throws(actualDispatch,/HOLD/);passed++;
 test(db=>{const x=make();assert.equal(db.reserve(x.e,x.b).result,'FIXTURE_RESERVED');assert.equal(db.complete(x.e,x.b,x.a,x.o).result,'FIXTURE_EVIDENCE_PASS');const y=make('SUSPEND_USER',x.e.payload.caseId);db.reserve(y.e,y.b);assert.equal(db.complete(y.e,y.b,y.a,y.o).result,'FIXTURE_EVIDENCE_PASS');assert.equal(db.status().completed,2);assert.throws(()=>db.reserve(x.e,x.b));});
 test(db=>{const x=make('SUSPEND_USER');assert.throws(()=>db.reserve(x.e,x.b),/ACTIVATION_REQUIRED/)});
 for(const change of [{mode:'ACTUAL_EVIDENCE_ONLY'},{purpose:'PREPARATION_ONLY'},{dispatchAuthorized:true},{globalExclusive:false},{noOperationalPool:false},{expiresAt:iso(now-1)},{reviewId:1}])test(db=>{const x=make();assert.throws(()=>db.reserve(sign({...x.e.payload,...change},'owner',domains.consent),x.b));assert.equal(db.status().gate.active,null)});
 test(db=>{const x=make();const b=sign({...x.b.payload,group2CannotUnlock:false},'observer',domains.baseline);const e=sign({...x.e.payload,baselineDigest:sha(b)},'owner',domains.consent);assert.throws(()=>db.reserve(e,b),/BASELINE/)});
 test((db,dir)=>{const x=make();db.reserve(x.e,x.b);const d2=openFixtureConsent(dir,keys,()=>now);try{const y=make();assert.throws(()=>d2.reserve(y.e,y.b),/EXCLUSIVE_HOLD/)}finally{d2.close()}});
 for(const change of [{persistedState:'failed'},{readBackConfirmed:false},{result:'HTTP_ACK'},{commandId:id()}])test((db,dir)=>{const x=make();db.reserve(x.e,x.b);const a=sign({...x.a.payload,...change},'executor',domains.ack);const o=sign({...x.o.payload,ackDigest:sha(a)},'observer',domains.readback);assert.equal(db.complete(x.e,x.b,a,o).result,'FIXTURE_HOLD');const d2=openFixtureConsent(dir,keys,()=>now);try{const y=make();assert.throws(()=>d2.reserve(y.e,y.b),/EXCLUSIVE_HOLD/)}finally{d2.close()}});
 for(const change of [{group:2},{complete:false},{nonTargetDigest:sha('changed')},{at:iso(now-300001)}])test(db=>{const x=make();db.reserve(x.e,x.b);const o=sign({...x.o.payload,...change},'observer',domains.readback);assert.equal(db.complete(x.e,x.b,x.a,o).result,'FIXTURE_HOLD')});
 test(db=>{const x=make();db.reserve(x.e,x.b);const e=sign({...x.e.payload,expiresAt:iso(now+9000)},'owner',domains.consent);const a=sign({...x.a.payload,consentDigest:sha(e)},'executor',domains.ack);const o=sign({...x.o.payload,ackDigest:sha(a)},'observer',domains.readback);assert.equal(db.complete(e,x.b,a,o).result,'FIXTURE_HOLD')});
 test(db=>{const x=make();db.reserve(x.e,x.b);assert.equal(db.complete(x.e,x.b,x.a,x.o).result,'FIXTURE_EVIDENCE_PASS');const y=make('SUSPEND_USER',x.e.payload.caseId,sha('other'));assert.throws(()=>db.reserve(y.e,y.b),/ACTIVATION_REQUIRED/)});
 console.log(JSON.stringify({result:'PHYSICAL_PREPARATION_FIXTURE_PASS',passed,actualResolverHistorical:6,actualCommands:0,actualAck:0,physicalGate:'HOLD'}));
})().catch(e=>{console.error(e);process.exitCode=1});

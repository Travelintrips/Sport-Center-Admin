const assert=require('node:assert/strict'),c=require('node:crypto');
const {actualPreflight,evaluateFixtureCoverage,normalizeFixtureExecutor,actualDispatch,required}=require('./qaDeviceExclusiveGate.cjs');
const {flows,serial,candidate,pair,executor,sha}=require('./qaPhysicalLifecycleEvidence.fixture-contract.cjs');
const coverage=()=>({mode:'FIXTURE_ONLY',serial,completeInventory:true,paths:required.map(id=>({id,sourceHash:sha(id),acquireBeforeIO:true,releaseAfterIO:true,noBypass:true,proofType:'FIXTURE_TRACE'})),mutex:'LOCAL_FIXTURE_ONLY',nonBlocking:true,abandonedRejected:true,nonTargetUnchanged:true,workerUnchanged:true,prodUnchanged:true});
function args(flow='ADMIN_PIN',action='ACTIVATE_USER'){
 const identityRef=sha(flows[flow]),before=action==='ACTIVATE_USER'?2:1,after=action==='ACTIVATE_USER'?1:2;
 return {mode:'FIXTURE_ONLY',lease:{caseId:c.randomUUID(),caseDigest:sha(flow),flow,kind:flows[flow],identityRef,serial,candidate,pairDigest:pair,executorHash:executor,leaseId:c.randomUUID(),commandId:c.randomUUID(),action,before,after,dispatchAuthorized:false},localIdentity:{identityRef,uid:999,qaOnly:true,role:0,enabled:true,nonTargetUnchanged:true},result:{readBackConfirmed:true,deviceUid:999,beforeCount:112,afterCount:112,beforeGroup:before,afterGroup:after,enabledAfter:true,accessBlockedByGroup:after===2,errorCode:null},exclusiveTrace:coverage()};
}
let pass=0;const actual=actualPreflight();assert.equal(actual.result,'ACTUAL_DEVICE_EXCLUSIVITY_HOLD');assert.equal(actual.executionAuthorized,false);assert.equal(actual.completeCallerInventory,false);pass++;
assert.throws(actualDispatch,/HOLD/);pass++;
assert.equal(evaluateFixtureCoverage(coverage()).result,'FIXTURE_COVERAGE_PASS');pass++;
for(const f of Object.keys(flows))for(const a of ['ACTIVATE_USER','SUSPEND_USER']){const r=normalizeFixtureExecutor(args(f,a));assert.equal(r.result,'FIXTURE_EXECUTOR_SHAPE_PASS');assert.equal(r.executionAuthorized,false);assert.equal(r.physicalAcceptance,false);pass++}
for(const change of [
 x=>x.mode='ACTUAL',x=>x.lease.dispatchAuthorized=true,x=>x.lease.serial='wrong',x=>x.lease.executorHash=sha('other'),x=>x.lease.kind='VIS',x=>x.lease.before=1,x=>x.localIdentity.qaOnly=false,x=>x.localIdentity.role=1,x=>x.localIdentity.identityRef=sha('other'),x=>x.localIdentity.nonTargetUnchanged=false,
 x=>x.result.deviceUid=998,x=>x.result.readBackConfirmed=false,x=>x.result.afterCount=113,x=>x.result.beforeGroup=1,x=>x.result.afterGroup=2,x=>x.result.enabledAfter=false,x=>x.result.accessBlockedByGroup=true,x=>x.result.errorCode='TIMEOUT',
 x=>x.exclusiveTrace.completeInventory=false,x=>x.exclusiveTrace.paths.pop(),x=>x.exclusiveTrace.paths[0].acquireBeforeIO=false,x=>x.exclusiveTrace.paths[0].releaseAfterIO=false,x=>x.exclusiveTrace.paths[0].noBypass=false,x=>x.exclusiveTrace.nonBlocking=false,x=>x.exclusiveTrace.abandonedRejected=false,x=>x.exclusiveTrace.mutex='Global\\X904_VMSC_PRIMARY_SYNC',x=>x.exclusiveTrace.workerUnchanged=false,x=>x.exclusiveTrace.prodUnchanged=false
]){const x=args();change(x);assert.throws(()=>normalizeFixtureExecutor(x));pass++}
console.log('DEVICE_EXCLUSIVE_GATE_FIXTURE '+pass+'/'+pass+' PASS; executor shape=12/12; ACTUAL_DEVICE_EXCLUSIVITY_HOLD; physicalAcceptance=false');
